//! Signing in to remote access: the hashed password, the browsers signed in
//! now, and a pause after too many wrong passwords.

use std::{
    cmp::Reverse,
    fs, io,
    num::NonZeroU32,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use ring::{
    digest, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};

use super::cert;

/// The shortest password remote access takes.
pub const MIN_PASSWORD: usize = 12;
/// The longest password remote access takes.
pub const MAX_PASSWORD: usize = 1024;
/// How long a browser stays signed in, at most until Ruru restarts.
const SESSION_LIFE: Duration = Duration::from_secs(12 * 60 * 60);
/// How long it stays signed in with Keep me signed in, restarts included.
const KEPT_LIFE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// The file in [`cert::FOLDER`] with the sessions kept across restarts.
const FILE: &str = "sessions.json";
/// How many seconds a last use may go unsaved.
const SAVE_EVERY: u64 = 5 * 60;
/// The most browsers signed in at once; the least recently used makes way.
const MAX_SESSIONS: usize = 32;
/// Wrong passwords in a row before sign-in pauses.
const MAX_FAILURES: u32 = 5;
/// How long sign-in pauses after that, and after each further wrong one.
const PAUSE: Duration = Duration::from_secs(60);

const SCHEME: &str = "pbkdf2-sha256";
const ALGORITHM: pbkdf2::Algorithm = pbkdf2::PBKDF2_HMAC_SHA256;
const ITERATIONS: u32 = 600_000;
const HASH_LEN: usize = digest::SHA256_OUTPUT_LEN;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "This computer gave no random numbers.".to_string())?;
    Ok(bytes)
}

/// Checks a new password and hashes it for the settings file. Slow on
/// purpose: run it off the main thread.
pub fn hash(password: &str) -> Result<String, String> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(format!(
            "Use a password of at least {MIN_PASSWORD} characters."
        ));
    }
    if password.len() > MAX_PASSWORD {
        return Err("The password is too long.".into());
    }
    let salt = random::<16>()?;
    let mut out = [0; HASH_LEN];
    let iterations = NonZeroU32::new(ITERATIONS).ok_or("no iterations")?;
    pbkdf2::derive(ALGORITHM, iterations, &salt, password.as_bytes(), &mut out);
    Ok(format!(
        "{SCHEME}${ITERATIONS}${}${}",
        hex(&salt),
        hex(&out)
    ))
}

/// Whether `password` is the one behind `hash`. A hash Ruru can't read
/// matches nothing. Slow on purpose.
pub fn matches(hash: &str, password: &str) -> bool {
    if password.len() > MAX_PASSWORD {
        return false;
    }
    let parts: Vec<&str> = hash.split('$').collect();
    let [SCHEME, iterations, salt, expected] = parts[..] else {
        return false;
    };
    let (Ok(iterations), Some(salt), Some(expected)) = (
        iterations.parse::<NonZeroU32>(),
        unhex(salt),
        unhex(expected),
    ) else {
        return false;
    };
    pbkdf2::verify(ALGORITHM, iterations, &salt, password.as_bytes(), &expected).is_ok()
}

/// One browser signed in. Its token is only ever kept as a hash.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Session {
    /// Names the session to the page, which never sees the token's hash.
    id: String,
    key: String,
    /// The browser, as [`super::browser::name`] reads it.
    name: String,
    /// When it was last used and when it ends, in seconds since 1970.
    used: u64,
    until: u64,
    /// The user ticked Keep me signed in, so it outlives a restart.
    #[serde(skip, default = "kept")]
    kept: bool,
}

/// Every session read from the file is one that was kept.
fn kept() -> bool {
    true
}

/// The sessions kept across restarts, as the file holds them.
#[derive(Serialize, Deserialize)]
struct Saved<S> {
    /// The [`key`] of the password hash they signed in with. Sessions from
    /// before a password change are never read back.
    password: String,
    sessions: S,
}

/// A signed-in browser as Remote access lists it in the browser.
///
/// Mirrored by `SignedInBrowser` in `src/app/bridge.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedInBrowser {
    pub id: String,
    pub name: String,
    /// It is the browser asking.
    pub current: bool,
    /// Seconds since 1970.
    pub last_used: u64,
    pub until: u64,
}

/// The browsers signed in with one password, and the wrong passwords so far.
/// Those that asked to stay signed in are also in [`FILE`].
pub struct Sessions {
    file: PathBuf,
    password: String,
    list: Vec<Session>,
    /// When the file was last written, in seconds since 1970.
    saved: u64,
    failures: u32,
    paused_until: Option<Instant>,
}

/// The hash a token, or the password's own hash, is known by.
fn key(token: &str) -> String {
    hex(digest::digest(&digest::SHA256, token.as_bytes()).as_ref())
}

/// The time sessions are measured in: seconds since 1970, which still count
/// after a restart.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// How long a browser stays signed in.
pub fn life(keep: bool) -> Duration {
    if keep { KEPT_LIFE } else { SESSION_LIFE }
}

/// Deletes the sessions kept in `folder`, signing those browsers out.
pub fn forget(folder: &Path) -> io::Result<()> {
    remove(&folder.join(FILE))
}

fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

impl Sessions {
    /// The sessions kept in `folder` that signed in with the password behind
    /// `password_hash`. A file Ruru can't read signs everyone out.
    pub fn load(folder: &Path, password_hash: &str) -> Self {
        let file = folder.join(FILE);
        let password = key(password_hash);
        let list = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Saved<Vec<Session>>>(&bytes).ok())
            .filter(|saved| saved.password == password)
            .map(|saved| saved.sessions)
            .unwrap_or_default();
        Self {
            file,
            password,
            list,
            saved: 0,
            failures: 0,
            paused_until: None,
        }
    }

    /// Whether these browsers signed in with the password behind
    /// `password_hash`.
    pub fn belong_to(&self, password_hash: &str) -> bool {
        self.password == key(password_hash)
    }

    /// Writes the kept sessions. When that fails, removes the file instead:
    /// better to sign in again after a restart than to bring back a browser
    /// that was signed out.
    fn save(&mut self, now: u64) -> Result<(), String> {
        self.saved = now;
        let kept = Saved {
            password: self.password.clone(),
            sessions: self.list.iter().filter(|s| s.kept).collect::<Vec<_>>(),
        };
        let fresh = self.file.with_extension("new");
        let written = serde_json::to_string(&kept)
            .map_err(io::Error::from)
            .and_then(|text| cert::write_private(&fresh, &text))
            .and_then(|()| fs::rename(&fresh, &self.file));
        let Err(err) = written else { return Ok(()) };
        eprintln!("Ruru: the signed-in browsers could not be saved: {err}");
        remove(&self.file).map_err(|err| {
            format!("Ruru couldn’t save this, so the browser may be signed in again after a restart: {err}")
        })
    }

    /// Whether sign-in is paused at `now`.
    pub fn paused(&self, now: Instant) -> bool {
        self.paused_until.is_some_and(|until| until > now)
    }

    /// Counts a wrong password.
    pub fn failed(&mut self, now: Instant) {
        self.failures = self.failures.saturating_add(1);
        if self.failures >= MAX_FAILURES {
            self.paused_until = Some(now + PAUSE);
        }
    }

    /// Signs the browser called `name` in at `now`, returning its token.
    pub fn open(&mut self, name: String, keep: bool, now: u64) -> Result<String, String> {
        let token = hex(&random::<32>()?);
        let id = hex(&random::<8>()?);
        self.failures = 0;
        self.paused_until = None;
        self.list.retain(|session| session.until > now);
        let mut save = keep;
        if self.list.len() >= MAX_SESSIONS
            && let Some(oldest) = (0..self.list.len()).min_by_key(|&at| self.list[at].used)
        {
            save |= self.list.remove(oldest).kept;
        }
        self.list.push(Session {
            id,
            key: key(&token),
            name,
            used: now,
            until: now + life(keep).as_secs(),
            kept: keep,
        });
        if save {
            self.save(now)?;
        }
        Ok(token)
    }

    /// Whether `token` is signed in at `now`, which counts as using it.
    pub fn touch(&mut self, token: &str, now: u64) -> bool {
        let key = key(token);
        let Some(session) = self
            .list
            .iter_mut()
            .find(|session| session.key == key && session.until > now)
        else {
            return false;
        };
        session.used = now;
        // Often enough to be useful after a restart, without a write for
        // every request. A failed one is logged and changes nothing here.
        if session.kept && now.abs_diff(self.saved) >= SAVE_EVERY {
            let _ = self.save(now);
        }
        true
    }

    /// The browsers signed in at `now`, the last used first. `token` is the
    /// one asking.
    pub fn browsers(&self, token: &str, now: u64) -> Vec<SignedInBrowser> {
        let current = key(token);
        let mut browsers: Vec<_> = self
            .list
            .iter()
            .filter(|session| session.until > now)
            .map(|session| SignedInBrowser {
                id: session.id.clone(),
                name: session.name.clone(),
                current: session.key == current,
                last_used: session.used,
                until: session.until,
            })
            .collect();
        browsers.sort_by_key(|browser| (!browser.current, Reverse(browser.last_used)));
        browsers
    }

    /// Signs the browser with `token` out.
    pub fn close(&mut self, token: &str, now: u64) -> Result<(), String> {
        let key = key(token);
        self.close_where(now, |session| session.key == key)
    }

    /// Signs the browser listed as `id` out.
    pub fn close_id(&mut self, id: &str, now: u64) -> Result<(), String> {
        self.close_where(now, |session| session.id == id)
    }

    fn close_where(&mut self, now: u64, gone: impl Fn(&Session) -> bool) -> Result<(), String> {
        let was_kept = self
            .list
            .iter()
            .any(|session| gone(session) && session.kept);
        self.list.retain(|session| !gone(session));
        if was_kept { self.save(now) } else { Ok(()) }
    }
}

#[cfg(test)]
mod tests {
    use super::super::cert::tests::TempDir;
    use super::*;

    #[test]
    fn only_the_same_password_matches_and_each_hash_has_its_own_salt() {
        let first = hash("correct horse battery").unwrap();
        assert!(matches(&first, "correct horse battery"));
        assert!(!matches(&first, "correct horse batterz"));
        assert!(!first.contains("correct"));
        assert_ne!(first, hash("correct horse battery").unwrap());
    }

    #[test]
    fn short_and_long_passwords_are_refused() {
        assert!(hash("elevenchars").unwrap_err().contains("12 characters"));
        assert!(hash(&"a".repeat(MAX_PASSWORD + 1)).is_err());
    }

    #[test]
    fn an_unreadable_hash_matches_nothing() {
        for bad in [
            "",
            "x",
            "pbkdf2-sha256$0$00$00",
            "pbkdf2-sha256$1$zz$00",
            "md5$1$00$00",
        ] {
            assert!(!matches(bad, ""), "{bad}");
        }
    }

    const HASH: &str = "the password's hash";
    const DAY: u64 = 24 * 60 * 60;

    fn sessions(dir: &TempDir) -> Sessions {
        fs::create_dir_all(&dir.0).unwrap();
        Sessions::load(&dir.0, HASH)
    }

    fn open(sessions: &mut Sessions, keep: bool, now: u64) -> String {
        sessions.open("Safari on iPhone".into(), keep, now).unwrap()
    }

    #[test]
    fn a_session_ends_after_12_hours_or_30_days_when_kept() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let short = open(&mut sessions, false, DAY);
        let long = open(&mut sessions, true, DAY);
        assert!(!sessions.touch("guess", DAY));
        assert!(sessions.touch(&short, DAY + DAY / 2 - 1));
        assert!(!sessions.touch(&short, DAY + DAY / 2));
        // Using it does not make it last longer.
        assert!(sessions.touch(&long, 31 * DAY - 1));
        assert!(!sessions.touch(&long, 31 * DAY));
        assert!(sessions.browsers(&long, 31 * DAY).is_empty());
    }

    #[test]
    fn only_kept_sessions_outlive_a_restart_and_only_as_hashes() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let short = open(&mut before, false, DAY);
        let long = open(&mut before, true, DAY);
        assert!(before.touch(&long, 2 * DAY));
        let file = fs::read_to_string(dir.0.join(FILE)).unwrap();
        assert!(!file.contains(&long) && !file.contains(&short));

        let mut after = sessions(&dir);
        assert!(!after.touch(&short, DAY));
        let listed = after.browsers(&long, 2 * DAY);
        assert_eq!(listed.len(), 1);
        assert!(listed[0].current);
        assert_eq!(listed[0].last_used, 2 * DAY);
        assert!(after.touch(&long, 2 * DAY));
        assert!(!after.touch(&long, 31 * DAY));
    }

    #[test]
    fn a_new_password_or_an_unreadable_file_signs_everyone_out() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let token = open(&mut before, true, DAY);
        assert!(before.belong_to(HASH));
        assert!(!before.belong_to("another"));
        assert!(!Sessions::load(&dir.0, "another").touch(&token, DAY));
        assert!(sessions(&dir).touch(&token, DAY));
        fs::write(dir.0.join(FILE), "nonsense").unwrap();
        assert!(!sessions(&dir).touch(&token, DAY));
    }

    #[test]
    fn forgetting_removes_the_file_and_may_find_none() {
        let dir = TempDir::new();
        let token = open(&mut sessions(&dir), true, DAY);
        forget(&dir.0).unwrap();
        forget(&dir.0).unwrap();
        assert!(!sessions(&dir).touch(&token, DAY));
    }

    #[test]
    fn a_browser_signed_out_stays_out_after_a_restart() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let phone = open(&mut before, true, DAY);
        let laptop = open(&mut before, true, DAY + 5);
        let tablet = open(&mut before, true, DAY + 9);
        let listed = before.browsers(&phone, DAY + 10);
        assert_eq!(
            listed.iter().map(|b| b.last_used).collect::<Vec<_>>(),
            [DAY, DAY + 9, DAY + 5],
            "this browser first, then the last used"
        );
        before.close_id(&listed[2].id, DAY + 10).unwrap();
        before.close(&tablet, DAY + 10).unwrap();
        for mut sessions in [before, sessions(&dir)] {
            assert!(sessions.touch(&phone, DAY + 10));
            assert!(!sessions.touch(&laptop, DAY + 10));
            assert!(!sessions.touch(&tablet, DAY + 10));
        }
    }

    #[test]
    fn a_sign_out_that_cannot_be_saved_says_so() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let token = open(&mut sessions, true, DAY);
        // Neither replaced by a file nor removed as one.
        fs::remove_file(dir.0.join(FILE)).unwrap();
        fs::create_dir_all(dir.0.join(FILE).join("x")).unwrap();
        assert!(sessions.close(&token, DAY).is_err());
        assert!(!sessions.touch(&token, DAY));
    }

    #[test]
    fn the_least_recently_used_makes_way_when_there_are_too_many() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let first = open(&mut sessions, false, DAY);
        let second = open(&mut sessions, false, DAY + 1);
        for at in 2..MAX_SESSIONS as u64 {
            open(&mut sessions, false, DAY + at);
        }
        assert!(sessions.touch(&first, DAY + 100));
        open(&mut sessions, false, DAY + 101);
        assert!(sessions.touch(&first, DAY + 102));
        assert!(!sessions.touch(&second, DAY + 102));
        assert_eq!(sessions.list.len(), MAX_SESSIONS);
    }

    #[test]
    fn five_wrong_passwords_pause_sign_in_for_a_minute() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let now = Instant::now();
        for _ in 0..4 {
            sessions.failed(now);
        }
        assert!(!sessions.paused(now));
        sessions.failed(now);
        assert!(sessions.paused(now));
        let later = now + PAUSE;
        assert!(!sessions.paused(later));
        sessions.failed(later);
        assert!(sessions.paused(later));
        open(&mut sessions, false, DAY);
        assert!(!sessions.paused(later));
    }
}
