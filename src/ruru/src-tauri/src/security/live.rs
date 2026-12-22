//! What the agent is doing right now, in a small file of its own beside the
//! incidents. The wall reads it for browsers that follow an incident, and to
//! learn that something changed.

use std::{
    collections::BTreeMap,
    hash::{DefaultHasher, Hash, Hasher},
};

use serde::{Deserialize, Serialize};

use super::{Doing, What, config::Files, report::Draft};

/// How long one step can take before it counts as left over from an agent
/// that ended without a word, in seconds.
const STALE: u64 = 10 * 60;

/// The file's contents.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Live {
    /// Different after every change to a saved incident or report.
    changes: u64,
    /// By incident.
    doing: BTreeMap<String, Doing>,
    /// The report being written, by its id.
    draft: Option<(String, Draft)>,
}

impl Live {
    /// Nothing under way, for an agent that starts at `now`. It counts on from
    /// the time, so it never repeats what the agent before it wrote.
    pub fn begin(now: u64) -> Self {
        Self {
            changes: now,
            ..Self::default()
        }
    }

    /// What is being done about incident `id` at `now`.
    pub fn doing(&self, id: &str, now: u64) -> Option<Doing> {
        self.doing
            .get(id)
            .filter(|doing| now < doing.since + STALE)
            .cloned()
    }

    /// The finished parts of report `id` while it is being written.
    pub fn draft(&self, id: &str) -> Option<&Draft> {
        let (of, draft) = self.draft.as_ref()?;
        (of == id).then_some(draft)
    }

    /// Takes in what is going on at `now`: whether anything was `saved`, each
    /// incident's step with its pictures, and the report being written.
    /// Returns whether there is something to tell.
    pub fn update(
        &mut self,
        now: u64,
        saved: bool,
        doing: BTreeMap<String, (What, usize)>,
        draft: Option<&(String, Draft)>,
    ) -> bool {
        let doing: BTreeMap<_, _> = doing
            .into_iter()
            .map(|(id, (what, pictures))| {
                let since = self
                    .doing
                    .get(&id)
                    .filter(|before| before.what == what)
                    .map_or(now, |before| before.since);
                let doing = Doing {
                    what,
                    since,
                    pictures,
                };
                (id, doing)
            })
            .collect();
        if !saved && doing == self.doing && draft == self.draft.as_ref() {
            return false;
        }
        self.changes += 1;
        self.doing = doing;
        self.draft = draft.cloned();
        true
    }
}

/// A number that is another one after anything a browser shows of the
/// incidents changed. Blocks.
pub fn stamp(files: &Files) -> u64 {
    let mut hasher = DefaultHasher::new();
    std::fs::read(files.live()).ok().hash(&mut hasher);
    // One deleted, and an answer the agent has yet to take in.
    for path in [files.incidents(), files.waiting()] {
        std::fs::metadata(path)
            .ok()
            .and_then(|data| Some((data.modified().ok()?, data.len())))
            .hash(&mut hasher);
    }
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{Verdict, config::Given, incident::Response, store::TestDir};

    fn doing(what: What, pictures: usize) -> BTreeMap<String, (What, usize)> {
        BTreeMap::from([("1000-ab".to_string(), (what, pictures))])
    }

    #[test]
    fn a_step_keeps_the_time_it_began_until_the_next() {
        let mut live = Live::begin(1000);
        assert!(!live.update(1000, false, BTreeMap::new(), None));
        assert!(live.update(1001, false, doing(What::Looking, 2), None));
        assert!(!live.update(1002, false, doing(What::Looking, 2), None));
        assert!(live.update(1003, false, doing(What::Looking, 3), None));
        let now = live.doing("1000-ab", 1003).unwrap();
        assert_eq!((now.since, now.pictures), (1001, 3));
        assert!(live.update(1004, false, doing(What::Writing, 3), None));
        assert_eq!(live.doing("1000-ab", 1004).unwrap().since, 1004);
        assert_eq!(live.doing("2000-ab", 1004), None);
        assert_eq!(live.doing("1000-ab", 1004 + STALE), None, "left over");
        let before = live.clone();
        assert!(live.update(1005, true, doing(What::Writing, 3), None));
        assert_ne!(live, before, "something was saved");
    }

    #[test]
    fn a_draft_belongs_to_its_own_report() {
        let mut live = Live::begin(1000);
        let draft = ("1000-ab".to_string(), Draft::default());
        assert!(live.update(1000, false, BTreeMap::new(), Some(&draft)));
        assert!(live.draft("1000-ab").is_some() && live.draft("2000-ab").is_none());
        assert!(live.update(1000, false, BTreeMap::new(), None));
        assert!(live.draft("1000-ab").is_none());
    }

    #[test]
    fn the_stamp_changes_with_what_browsers_show() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut stamps = vec![stamp(&files)];
        let mut live = Live::begin(1000);
        files.save_live(&live).unwrap();
        stamps.push(stamp(&files));
        assert_eq!(stamp(&files), stamps[1], "nothing changed");
        live.update(1000, true, BTreeMap::new(), None);
        files.save_live(&live).unwrap();
        assert_eq!(files.live_now(), live);
        stamps.push(stamp(&files));
        let response = Response {
            response: Verdict::Confirmed,
            at: 1000,
        };
        let given = Given {
            incident: "1000-ab".into(),
            response,
        };
        files.leave_response(given).unwrap();
        stamps.push(stamp(&files));
        std::fs::create_dir(files.incidents()).unwrap();
        stamps.push(stamp(&files));
        let count = stamps.len();
        stamps.sort_unstable();
        stamps.dedup();
        assert_eq!(stamps.len(), count);
    }
}
