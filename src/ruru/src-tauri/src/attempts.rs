//! Counting wrong passwords, so guessing one from a browser takes too long to
//! be worth it.

use std::time::{Duration, Instant};

/// Wrong passwords in a row before the next has to wait.
const MAX_FAILURES: u32 = 5;
/// How long it waits, and again after each further wrong one.
const PAUSE: Duration = Duration::from_secs(60);

/// The wrong passwords so far, in a row.
#[derive(Debug, Default)]
pub struct Attempts {
    failures: u32,
    paused_until: Option<Instant>,
}

impl Attempts {
    pub const fn new() -> Self {
        Self {
            failures: 0,
            paused_until: None,
        }
    }

    /// Whether no password may be tried at `now`.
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

    /// Starts again after a right one.
    pub fn passed(&mut self) {
        *self = Self::new();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn five_wrong_passwords_pause_for_a_minute_and_a_right_one_starts_again() {
        let mut attempts = Attempts::new();
        let now = Instant::now();
        for _ in 0..4 {
            attempts.failed(now);
        }
        assert!(!attempts.paused(now));
        attempts.failed(now);
        assert!(attempts.paused(now + PAUSE / 2));
        let later = now + PAUSE + Duration::from_secs(1);
        assert!(!attempts.paused(later));
        attempts.failed(later);
        assert!(attempts.paused(later), "one more is enough to pause again");
        attempts.passed();
        assert!(!attempts.paused(later));
        attempts.failed(later);
        assert!(!attempts.paused(later));
    }
}
