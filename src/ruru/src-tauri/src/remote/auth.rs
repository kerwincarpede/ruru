//! Signing in to remote access: the hashed password, the browsers signed in
//! now, and a pause after too many wrong passwords.

use std::{
    collections::HashMap,
    num::NonZeroU32,
    time::{Duration, Instant},
};

use ring::{
    digest, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};

/// The shortest password remote access takes.
pub const MIN_PASSWORD: usize = 12;
/// The longest password remote access takes.
pub const MAX_PASSWORD: usize = 1024;
/// How long a browser stays signed in.
pub const SESSION_LIFE: Duration = Duration::from_secs(12 * 60 * 60);
/// The most browsers signed in at once; the oldest makes way.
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

/// The browsers signed in, by the digest of their token, and the wrong
/// passwords so far. Kept in memory: restarting Ruru signs everyone out.
#[derive(Default)]
pub struct Sessions {
    until: HashMap<Vec<u8>, Instant>,
    failures: u32,
    paused_until: Option<Instant>,
}

fn key(token: &str) -> Vec<u8> {
    digest::digest(&digest::SHA256, token.as_bytes())
        .as_ref()
        .to_vec()
}

impl Sessions {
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

    /// Signs a browser in, returning its token.
    pub fn open(&mut self, now: Instant) -> Result<String, String> {
        let token = hex(&random::<32>()?);
        self.failures = 0;
        self.paused_until = None;
        self.until.retain(|_, until| *until > now);
        if self.until.len() >= MAX_SESSIONS
            && let Some(oldest) = self
                .until
                .iter()
                .min_by_key(|(_, until)| **until)
                .map(|(key, _)| key.clone())
        {
            self.until.remove(&oldest);
        }
        self.until.insert(key(&token), now + SESSION_LIFE);
        Ok(token)
    }

    /// Whether `token` is signed in at `now`.
    pub fn valid(&self, token: &str, now: Instant) -> bool {
        self.until
            .get(&key(token))
            .is_some_and(|until| *until > now)
    }

    /// Signs the browser with `token` out.
    pub fn close(&mut self, token: &str) {
        self.until.remove(&key(token));
    }
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn sessions_end_when_closed_or_after_their_life() {
        let now = Instant::now();
        let mut sessions = Sessions::default();
        let token = sessions.open(now).unwrap();
        let other = sessions.open(now).unwrap();
        assert!(sessions.valid(&token, now));
        assert!(!sessions.valid("guess", now));
        assert!(!sessions.valid(&token, now + SESSION_LIFE));
        sessions.close(&token);
        assert!(!sessions.valid(&token, now));
        assert!(sessions.valid(&other, now));
    }

    #[test]
    fn the_oldest_session_makes_way_when_there_are_too_many() {
        let start = Instant::now();
        let mut sessions = Sessions::default();
        let first = sessions.open(start).unwrap();
        for at in 1..=MAX_SESSIONS as u64 {
            sessions.open(start + Duration::from_secs(at)).unwrap();
        }
        assert!(!sessions.valid(&first, start));
        assert_eq!(sessions.until.len(), MAX_SESSIONS);
    }

    #[test]
    fn five_wrong_passwords_pause_sign_in_for_a_minute() {
        let now = Instant::now();
        let mut sessions = Sessions::default();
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
        sessions.open(later).unwrap();
        assert!(!sessions.paused(later));
    }
}
