use std::{
    collections::BTreeMap,
    hash::{DefaultHasher, Hash, Hasher},
};

use serde::{Deserialize, Serialize};

use super::{Doing, House, Video, What, config::Files, report::Draft};

const STALE: u64 = 10 * 60;
const STUCK: u64 = 30 * 60;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Live {
    changes: u64,
    doing: BTreeMap<String, Doing>,
    draft: Option<(String, Draft)>,
    videos: BTreeMap<String, (Video, u64)>,
    pub house: Option<House>,
}

impl Live {
    pub fn begin(now: u64) -> Self {
        Self {
            changes: now,
            ..Self::default()
        }
    }

    pub fn doing(&self, id: &str, now: u64) -> Option<Doing> {
        self.doing
            .get(id)
            .filter(|doing| now < doing.since + STALE)
            .cloned()
    }

    pub fn draft(&self, id: &str) -> Option<&Draft> {
        let (of, draft) = self.draft.as_ref()?;
        (of == id).then_some(draft)
    }

    pub fn video(&self, id: &str, now: u64) -> Option<Video> {
        let (video, since) = *self.videos.get(id)?;
        let fresh = match video {
            Video::Making => now < since + STUCK,
            Video::Gone | Video::Failed | Video::Kept => now < since + STALE,
            Video::Partial => true,
        };
        fresh.then_some(video)
    }

    pub fn show_videos(&mut self, now: u64, videos: BTreeMap<String, Video>) -> bool {
        let videos: BTreeMap<_, _> = videos
            .into_iter()
            .map(|(id, video)| {
                let before = self.videos.get(&id).filter(|before| before.0 == video);
                let since = before.map_or(now, |before| before.1);
                (id, (video, since))
            })
            .collect();
        let changed = videos != self.videos;
        self.videos = videos;
        changed
    }

    pub fn update(
        &mut self,
        now: u64,
        saved: bool,
        doing: BTreeMap<String, (What, usize)>,
        draft: Option<&(String, Draft)>,
        house: Option<House>,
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
        if !saved && doing == self.doing && draft == self.draft.as_ref() && house == self.house {
            return false;
        }
        self.changes += 1;
        self.doing = doing;
        self.draft = draft.cloned();
        self.house = house;
        true
    }
}

pub fn stamp(files: &Files) -> u64 {
    let mut hasher = DefaultHasher::new();
    std::fs::read(files.live()).ok().hash(&mut hasher);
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
        assert!(!live.update(1000, false, BTreeMap::new(), None, None));
        assert!(live.update(1001, false, doing(What::Looking, 2), None, None));
        assert!(!live.update(1002, false, doing(What::Looking, 2), None, None));
        assert!(live.update(1003, false, doing(What::Looking, 3), None, None));
        let now = live.doing("1000-ab", 1003).unwrap();
        assert_eq!((now.since, now.pictures), (1001, 3));
        assert!(live.update(1004, false, doing(What::Writing, 3), None, None));
        assert_eq!(live.doing("1000-ab", 1004).unwrap().since, 1004);
        assert_eq!(live.doing("2000-ab", 1004), None);
        assert_eq!(live.doing("1000-ab", 1004 + STALE), None, "left over");
        let house = Some(House::default());
        assert!(live.update(1004, false, doing(What::Writing, 3), None, house.clone()));
        assert!(!live.update(1004, false, doing(What::Writing, 3), None, house));
        let before = live.clone();
        assert!(live.update(1005, true, doing(What::Writing, 3), None, None));
        assert_ne!(live, before, "something was saved");
    }

    #[test]
    fn a_video_is_told_until_it_is_old_news() {
        let mut live = Live::begin(1000);
        let shows = |video| BTreeMap::from([("1000-ab".to_string(), video)]);
        assert!(live.show_videos(1000, shows(Video::Making)));
        assert!(!live.show_videos(1100, shows(Video::Making)));
        assert_eq!(live.video("1000-ab", 1100), Some(Video::Making));
        assert_eq!(live.video("1000-ab", 1000 + STUCK), None, "left over");
        assert!(live.show_videos(1200, shows(Video::Gone)));
        assert_eq!(live.video("1000-ab", 1200), Some(Video::Gone));
        assert_eq!(live.video("1000-ab", 1200 + STALE), None);
        assert!(live.show_videos(1300, shows(Video::Partial)));
        assert_eq!(live.video("1000-ab", 1_000_000), Some(Video::Partial));
        assert_eq!(live.video("2000-ab", 1300), None);
        assert!(live.show_videos(1400, BTreeMap::new()));
    }

    #[test]
    fn a_draft_belongs_to_its_own_report() {
        let mut live = Live::begin(1000);
        let draft = ("1000-ab".to_string(), Draft::default());
        assert!(live.update(1000, false, BTreeMap::new(), Some(&draft), None));
        assert!(live.draft("1000-ab").is_some() && live.draft("2000-ab").is_none());
        assert!(live.update(1000, false, BTreeMap::new(), None, None));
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
        live.update(1000, true, BTreeMap::new(), None, None);
        files.save_live(&live).unwrap();
        assert_eq!(files.live_now(), live);
        stamps.push(stamp(&files));
        let response = Response {
            response: Verdict::Confirmed,
            at: 1000,
            by: None,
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
