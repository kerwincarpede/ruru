use std::{
    cmp::Reverse,
    fs, io,
    num::NonZeroU32,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use ring::{
    digest, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};

use super::cert;
use crate::{attempts::Attempts, people};

pub const MIN_PASSWORD: usize = 12;
pub const MAX_PASSWORD: usize = 1024;
const SESSION_LIFE: Duration = Duration::from_secs(12 * 60 * 60);
const KEPT_LIFE: Duration = Duration::from_secs(400 * 24 * 60 * 60);
const CODE_LIFE: u64 = 10 * 60;
const MAX_CODES: usize = 32;
const FILE: &str = "sessions.json";
const SAVE_EVERY: u64 = 5 * 60;
const MAX_SESSIONS: usize = 32;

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

pub fn random_id() -> Result<String, String> {
    Ok(hex(&random::<16>()?))
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Session {
    id: String,
    key: String,
    #[serde(default = "owner")]
    person: String,
    name: String,
    used: u64,
    until: u64,
    #[serde(skip, default = "kept")]
    kept: bool,
}

fn owner() -> String {
    people::OWNER.into()
}

fn kept() -> bool {
    true
}

#[derive(Serialize, Deserialize)]
struct Saved<S> {
    password: String,
    #[serde(default)]
    links: String,
    sessions: S,
}

struct Code {
    key: String,
    person: String,
    until: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held {
    pub id: String,
    pub person: String,
    pub kept: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub current: bool,
    pub last_used: u64,
    pub until: u64,
}

pub struct Sessions {
    file: PathBuf,
    password: String,
    list: Vec<Session>,
    codes: Vec<Code>,
    links: String,
    saved: u64,
    pub attempts: Attempts,
}

pub fn key(token: &str) -> String {
    hex(digest::digest(&digest::SHA256, token.as_bytes()).as_ref())
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

pub fn life(keep: bool) -> Duration {
    if keep { KEPT_LIFE } else { SESSION_LIFE }
}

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
    pub fn load(folder: &Path, password_hash: &str) -> Self {
        let file = folder.join(FILE);
        let password = key(password_hash);
        let saved = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Saved<Vec<Session>>>(&bytes).ok())
            .filter(|saved| saved.password == password);
        let (links, list) = saved
            .map(|saved| (saved.links, saved.sessions))
            .unwrap_or_default();
        let mut sessions = Self {
            file,
            password,
            list,
            codes: Vec::new(),
            links,
            saved: 0,
            attempts: Attempts::new(),
        };
        if sessions.links.is_empty() {
            sessions.links = random::<32>().map(|key| hex(&key)).unwrap_or_default();
            let _ = sessions.save(sessions.saved);
        }
        sessions
    }

    pub fn links(&self) -> &str {
        &self.links
    }

    pub fn belong_to(&self, password_hash: &str) -> bool {
        self.password == key(password_hash)
    }

    fn save(&mut self, now: u64) -> Result<(), String> {
        self.saved = now;
        let kept = Saved {
            password: self.password.clone(),
            links: self.links.clone(),
            sessions: self.list.iter().filter(|s| s.kept).collect::<Vec<_>>(),
        };
        let written = serde_json::to_string(&kept)
            .map_err(io::Error::from)
            .and_then(|text| {
                fs::create_dir_all(self.file.parent().unwrap_or(&self.file))?;
                cert::replace_private(&self.file, &text)
            });
        let Err(err) = written else { return Ok(()) };
        eprintln!("Ruru: the signed-in browsers could not be saved: {err}");
        remove(&self.file).map_err(|err| {
            format!("Ruru couldn’t save this, so the browser may be signed in again after a restart: {err}")
        })
    }

    pub fn open(
        &mut self,
        person: &str,
        name: String,
        keep: bool,
        now: u64,
    ) -> Result<String, String> {
        let token = hex(&random::<32>()?);
        let id = hex(&random::<8>()?);
        self.attempts.passed();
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
            person: person.into(),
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

    pub fn add_code(&mut self, person: &str, now: u64) -> Result<(String, u64), String> {
        let code = hex(&random::<20>()?);
        let until = now + CODE_LIFE;
        self.codes.retain(|code| code.until > now);
        if self.codes.len() >= MAX_CODES {
            self.codes.remove(0);
        }
        self.codes.push(Code {
            key: key(&code),
            person: person.into(),
            until,
        });
        Ok((code, until))
    }

    pub fn use_code(&mut self, code: &str, now: u64) -> Option<String> {
        let key = key(code);
        let at = self.codes.iter().position(|code| code.key == key)?;
        let code = self.codes.remove(at);
        (code.until > now).then_some(code.person)
    }

    pub fn touch(&mut self, token: &str, now: u64) -> Option<Held> {
        let key = key(token);
        let session = self
            .list
            .iter_mut()
            .find(|session| session.key == key && session.until > now)?;
        session.used = now;
        if session.kept {
            session.until = now + KEPT_LIFE.as_secs();
        }
        let held = Held {
            id: session.id.clone(),
            person: session.person.clone(),
            kept: session.kept,
        };
        if session.kept && now.abs_diff(self.saved) >= SAVE_EVERY {
            let _ = self.save(now);
        }
        Some(held)
    }

    pub fn person(&self, token: &str, now: u64) -> Option<String> {
        let key = key(token);
        self.list
            .iter()
            .find(|session| session.key == key && session.until > now)
            .map(|session| session.person.clone())
    }

    pub fn devices(&self, person: &str, current: Option<&str>, now: u64) -> Vec<Device> {
        let mut browsers: Vec<_> = self
            .list
            .iter()
            .filter(|session| session.person == person && session.until > now)
            .map(|session| Device {
                id: session.id.clone(),
                name: session.name.clone(),
                current: Some(session.id.as_str()) == current,
                last_used: session.used,
                until: session.until,
            })
            .collect();
        browsers.sort_by_key(|browser| (!browser.current, Reverse(browser.last_used)));
        browsers
    }

    pub fn close(&mut self, token: &str, now: u64) -> Result<(), String> {
        let key = key(token);
        self.close_where(now, |session| session.key == key)
    }

    pub fn close_id(&mut self, id: &str, now: u64) -> Result<(), String> {
        self.close_where(now, |session| session.id == id)
    }

    pub fn close_person(&mut self, person: &str, now: u64) -> Result<(), String> {
        self.codes.retain(|code| code.person != person);
        self.close_where(now, |session| session.person == person)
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
    use std::time::Instant;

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
        sessions
            .open("sam", "Safari on iPhone".into(), keep, now)
            .unwrap()
    }

    #[test]
    fn a_session_ends_after_12_hours_and_a_kept_one_400_days_after_its_last_visit() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let short = open(&mut sessions, false, DAY);
        let long = open(&mut sessions, true, DAY);
        assert!(sessions.touch("guess", DAY).is_none());
        assert_eq!(sessions.person("guess", DAY), None);
        assert_eq!(sessions.person(&short, DAY + DAY / 2), None);
        assert_eq!(sessions.person(&short, DAY + 60).as_deref(), Some("sam"));
        let used = |sessions: &Sessions| sessions.devices("sam", None, DAY + 60)[0].last_used;
        assert_eq!(used(&sessions), DAY, "listening is not using");
        assert!(sessions.touch(&short, DAY + DAY / 2 - 1).is_some());
        assert!(sessions.touch(&short, DAY + DAY / 2).is_none());
        let last = 400 * DAY;
        assert!(sessions.touch(&long, last).is_some());
        assert!(sessions.touch(&long, last + 400 * DAY - 1).is_some());
        assert!(sessions.touch(&long, last + 800 * DAY - 1).is_none());
        assert!(sessions.devices("sam", None, last + 800 * DAY).is_empty());
    }

    #[test]
    fn sessions_of_an_older_ruru_become_the_owners() {
        let dir = TempDir::new();
        fs::create_dir_all(&dir.0).unwrap();
        let old = serde_json::json!({ "password": key(HASH), "sessions": [{
            "id": "1", "key": key("token"), "name": "Safari on iPhone", "used": DAY, "until": 9 * DAY,
        }] });
        fs::write(dir.0.join(FILE), old.to_string()).unwrap();
        let mut sessions = sessions(&dir);
        let held = sessions.touch("token", 2 * DAY).unwrap();
        assert_eq!(held.person, people::OWNER);
        assert!(sessions.touch("token", 300 * DAY).is_some(), "renewed");
    }

    #[test]
    fn a_code_signs_in_once_within_ten_minutes() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let (code, until) = before.add_code("sam", DAY).unwrap();
        assert_eq!((code.len(), until), (40, DAY + 600));
        assert_eq!(before.use_code("guess", DAY), None);
        assert_eq!(before.use_code(&code, until - 1).as_deref(), Some("sam"));
        assert_eq!(before.use_code(&code, until - 1), None, "used");
        let (late, until) = before.add_code("sam", DAY).unwrap();
        assert_eq!(before.use_code(&late, until), None, "too late");
        let file = fs::read_to_string(dir.0.join(FILE)).unwrap();
        assert!(!file.contains(&code) && !file.contains(&late));
    }

    #[test]
    fn someone_removed_is_signed_out_everywhere() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let theirs = open(&mut before, true, DAY);
        let (code, _) = before.add_code("sam", DAY).unwrap();
        let mine = before.open("kim", "Edge on Windows".into(), true, DAY);
        let mine = mine.unwrap();
        before.close_person("sam", DAY).unwrap();
        assert_eq!(before.use_code(&code, DAY), None);
        for mut sessions in [before, sessions(&dir)] {
            assert!(sessions.touch(&theirs, DAY).is_none());
            assert_eq!(sessions.touch(&mine, DAY).unwrap().person, "kim");
        }
    }

    #[test]
    fn the_key_of_links_stays_until_the_password_changes() {
        let dir = TempDir::new();
        let first = sessions(&dir).links().to_string();
        assert_eq!(first.len(), 64);
        assert_eq!(sessions(&dir).links(), first);
        let other = Sessions::load(&dir.0, "another").links().to_string();
        assert_ne!(other, first);
        assert_ne!(
            sessions(&dir).links(),
            first,
            "the old one is gone for good"
        );
    }

    #[test]
    fn only_kept_sessions_outlive_a_restart_and_only_as_hashes() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let short = open(&mut before, false, DAY);
        let long = open(&mut before, true, DAY);
        assert!(before.touch(&long, 2 * DAY).is_some());
        let file = fs::read_to_string(dir.0.join(FILE)).unwrap();
        assert!(!file.contains(&long) && !file.contains(&short));

        let mut after = sessions(&dir);
        assert!(after.touch(&short, DAY).is_none());
        let current = after.touch(&long, 2 * DAY).unwrap().id;
        let listed = after.devices("sam", Some(&current), 2 * DAY);
        assert_eq!(listed.len(), 1);
        assert!(listed[0].current);
        assert_eq!(listed[0].last_used, 2 * DAY);
        assert!(after.touch(&long, 2 * DAY).is_some());
        assert!(after.touch(&long, 402 * DAY).is_none());
    }

    #[test]
    fn a_new_password_or_an_unreadable_file_signs_everyone_out() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let token = open(&mut before, true, DAY);
        assert!(before.belong_to(HASH));
        assert!(!before.belong_to("another"));
        assert!(sessions(&dir).touch(&token, DAY).is_some());
        assert!(
            Sessions::load(&dir.0, "another")
                .touch(&token, DAY)
                .is_none()
        );
        assert!(sessions(&dir).touch(&token, DAY).is_none(), "gone for good");
        let token = open(&mut sessions(&dir), true, DAY);
        fs::write(dir.0.join(FILE), "nonsense").unwrap();
        assert!(sessions(&dir).touch(&token, DAY).is_none());
    }

    #[test]
    fn forgetting_removes_the_file_and_may_find_none() {
        let dir = TempDir::new();
        let token = open(&mut sessions(&dir), true, DAY);
        forget(&dir.0).unwrap();
        forget(&dir.0).unwrap();
        assert!(sessions(&dir).touch(&token, DAY).is_none());
    }

    #[test]
    fn a_browser_signed_out_stays_out_after_a_restart() {
        let dir = TempDir::new();
        let mut before = sessions(&dir);
        let phone = open(&mut before, true, DAY);
        let laptop = open(&mut before, true, DAY + 5);
        let tablet = open(&mut before, true, DAY + 9);
        let current = before.touch(&phone, DAY).unwrap().id;
        let listed = before.devices("sam", Some(&current), DAY + 10);
        assert_eq!(
            listed.iter().map(|b| b.last_used).collect::<Vec<_>>(),
            [DAY, DAY + 9, DAY + 5],
            "this browser first, then the last used"
        );
        before.close_id(&listed[2].id, DAY + 10).unwrap();
        before.close(&tablet, DAY + 10).unwrap();
        for mut sessions in [before, sessions(&dir)] {
            assert!(sessions.touch(&phone, DAY + 10).is_some());
            assert!(sessions.touch(&laptop, DAY + 10).is_none());
            assert!(sessions.touch(&tablet, DAY + 10).is_none());
        }
    }

    #[test]
    fn a_sign_out_that_cannot_be_saved_says_so() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let token = open(&mut sessions, true, DAY);
        fs::remove_file(dir.0.join(FILE)).unwrap();
        fs::create_dir_all(dir.0.join(FILE).join("x")).unwrap();
        assert!(sessions.close(&token, DAY).is_err());
        assert!(sessions.touch(&token, DAY).is_none());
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
        assert!(sessions.touch(&first, DAY + 100).is_some());
        open(&mut sessions, false, DAY + 101);
        assert!(sessions.touch(&first, DAY + 102).is_some());
        assert!(sessions.touch(&second, DAY + 102).is_none());
        assert_eq!(sessions.list.len(), MAX_SESSIONS);
    }

    #[test]
    fn signing_in_forgets_the_wrong_passwords_before_it() {
        let dir = TempDir::new();
        let mut sessions = sessions(&dir);
        let now = Instant::now();
        for _ in 0..5 {
            sessions.attempts.failed(now);
        }
        assert!(sessions.attempts.paused(now));
        open(&mut sessions, false, DAY);
        assert!(!sessions.attempts.paused(now));
    }
}
