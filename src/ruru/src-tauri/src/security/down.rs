use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::incident::Still;

const FORGOTTEN: u64 = 60 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trouble {
    Ai,
    Limit,
    Pictures,
    Storage,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Down {
    troubles: BTreeSet<Trouble>,
    unseen: BTreeMap<String, u64>,
    others_work: bool,
}

impl Down {
    pub fn has(&self, trouble: Trouble) -> bool {
        self.troubles.contains(&trouble)
    }

    pub fn failed(&mut self, trouble: Trouble, cameras: &[String], now: u64) -> bool {
        let mut new = self.troubles.insert(trouble);
        if trouble == Trouble::Pictures {
            new |= self.others_work && !cameras.iter().all(|name| self.unseen.contains_key(name));
            self.others_work &= !new;
            let unseen = cameras.iter().map(|name| (name.clone(), now));
            self.unseen.extend(unseen);
        }
        new
    }

    pub fn checked(&mut self, stills: &[Still], room: bool, now: u64) -> bool {
        if self.troubles.is_empty() {
            return false;
        }
        self.troubles.remove(&Trouble::Ai);
        self.troubles.remove(&Trouble::Storage);
        if room {
            self.troubles.remove(&Trouble::Limit);
        }
        let mut forgotten = false;
        self.unseen.retain(|name, at| {
            let seen = |still: &Still| still.camera == *name && still.shows >= *at;
            let waits = !stills.iter().any(seen);
            forgotten |= waits && now >= *at + FORGOTTEN;
            waits && now < *at + FORGOTTEN
        });
        self.others_work = !self.unseen.is_empty();
        if self.unseen.is_empty() {
            self.troubles.remove(&Trouble::Pictures);
        }
        self.troubles.is_empty() && !forgotten
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).into()).collect()
    }

    fn still(camera: &str, shows: u64) -> Still {
        Still {
            token: "t".into(),
            camera: camera.into(),
            shows,
            saved: shows,
            close: false,
        }
    }

    #[test]
    fn a_camera_that_fails_while_others_work_is_a_new_failure() {
        let mut down = Down::default();
        assert!(down.failed(Trouble::Pictures, &names(&["gate"]), 100));
        assert!(!down.failed(Trouble::Pictures, &names(&["yard"]), 101));
        assert!(!down.checked(&[still("yard", 110)], true, 110));
        assert!(!down.failed(Trouble::Pictures, &names(&["gate"]), 120));
        assert!(down.failed(Trouble::Pictures, &names(&["shed"]), 121));
        assert!(!down.failed(Trouble::Pictures, &names(&["yard"]), 122));
        let old = [still("gate", 100), still("shed", 130), still("yard", 130)];
        assert!(!down.checked(&old, true, 130), "the gate is not new");
        assert!(down.checked(&[still("gate", 140)], true, 140));
        assert!(!down.checked(&[still("gate", 150)], true, 150), "said once");
        assert_eq!(down, Down::default());
    }

    #[test]
    fn a_camera_nobody_passed_for_an_hour_no_longer_counts() {
        let mut down = Down::default();
        down.failed(Trouble::Pictures, &names(&["gate", "yard"]), 100);
        assert!(!down.checked(&[still("gate", 200)], true, 200));
        assert!(
            !down.checked(&[still("gate", 3700)], true, 3700),
            "the yard gave nothing"
        );
        assert_eq!(down, Down::default());
        assert!(down.failed(Trouble::Pictures, &names(&["yard"]), 3800));
    }

    #[test]
    fn a_failing_ai_is_told_again_while_the_limit_lasts() {
        let mut down = Down::default();
        assert!(down.failed(Trouble::Limit, &[], 100));
        assert!(down.failed(Trouble::Ai, &[], 110));
        assert!(!down.failed(Trouble::Ai, &[], 120));
        assert!(!down.checked(&[], false, 130));
        assert!(!down.failed(Trouble::Limit, &[], 140));
        assert!(down.failed(Trouble::Ai, &[], 150));
        assert!(down.checked(&[], true, 160));
    }
}
