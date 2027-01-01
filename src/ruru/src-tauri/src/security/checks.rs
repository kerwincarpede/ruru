use std::{collections::BTreeMap, sync::Arc};

use super::incident::{About, Incident, Still};

pub const AGAIN: u64 = 5;
const AGAIN_CONFIRMED: u64 = 45;
pub const CONFIRMED_FOR: u64 = 60;
const SPARE: u64 = 10;
const AGAIN_QUIETLY: u64 = 60;
const LONGEST_RETRY: u64 = 60;
const GIVE_UP: u64 = 10 * 60;
pub const RECENT: u64 = GIVE_UP - 60;
const SCANNED: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Subject {
    Camera(String),
    Scan { cameras: Vec<String>, alarm: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    pub stills: Vec<Still>,
    pub evidence: String,
    pub requests: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    pub incident: String,
    pub subject: Subject,
    pub alarm: bool,
    pub first: bool,
    pub period: u64,
    pub package: Option<Arc<Package>>,
    pub after: u64,
    pub more: Vec<Still>,
    pub past: bool,
    pub only_new: bool,
    sees_alert: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Waiting,
    Asking,
    Answered { at: u64, confirmed: Option<u64> },
    Failed { at: u64, since: u64, times: u32 },
}

impl Check {
    pub fn about(&self, requests: usize) -> About {
        let cameras = match &self.subject {
            Subject::Camera(camera) => vec![camera.clone()],
            Subject::Scan { cameras, .. } => cameras.clone(),
        };
        About { cameras, requests }
    }
}

#[derive(Debug)]
struct Watch {
    stage: Stage,
    begun: u64,
    seen: u64,
    saw_alert: bool,
    asked: u64,
    failing: Option<(u64, u32)>,
    package: Option<Arc<Package>>,
    again: Option<(usize, bool)>,
    order: usize,
    near: bool,
    more: Vec<Still>,
    past: bool,
    only_new: bool,
    asked_late: bool,
    asked_past: bool,
}

#[derive(Debug, Default)]
pub struct Checks {
    incident: String,
    period: u64,
    pub since: Option<u64>,
    watches: BTreeMap<Subject, Watch>,
}

impl Checks {
    pub fn follow(&mut self, incident: Option<&Incident>) {
        let id = incident.map(|incident| incident.id.as_str());
        if id == Some(self.incident.as_str()) {
            return;
        }
        self.watches.clear();
        self.incident = id.unwrap_or_default().into();
        if let Some(incident) = incident
            && !incident.requests.is_empty()
            && incident.assessments.is_empty()
        {
            let alarm = incident.requests.iter().any(|asked| asked.minutes == 0);
            self.scan(&incident.cameras, incident.near(), alarm);
        }
    }

    pub fn scan(&mut self, cameras: &[String], near: &[String], alarm: bool) {
        let rest: Vec<String> = cameras
            .iter()
            .filter(|camera| !near.contains(camera))
            .cloned()
            .collect();
        let groups = near.chunks(SCANNED).chain(rest.chunks(SCANNED));
        for (order, cameras) in groups.enumerate() {
            let subject = Subject::Scan {
                cameras: cameras.to_vec(),
                alarm,
            };
            let near = near.contains(&cameras[0]);
            match self.watches.get_mut(&subject) {
                Some(watch) if watch.stage == Stage::Asking => watch.again = Some((order, near)),
                _ => {
                    self.watches.insert(subject, Watch::scan(order, near));
                }
            }
        }
    }

    pub fn due(&self, incident: &Incident, now: u64, armed: impl Fn(&str) -> bool) -> Vec<Check> {
        if incident.id != self.incident {
            return Vec::new();
        }
        let mut due = Vec::new();
        for (subject, watch) in &self.watches {
            let Subject::Scan { alarm, cameras } = subject else {
                continue;
            };
            if !*alarm && !incident.pictures_are_in(now) {
                continue;
            }
            let check = self.check(subject, *alarm, now);
            let check = if watch.is_due(now, false, *alarm) {
                check
            } else if let Some((more, past)) = self.more(watch, incident, cameras, *alarm, now) {
                Check {
                    more,
                    past,
                    ..check
                }
            } else {
                continue;
            };
            due.push((*alarm, watch.begun, watch.order, check));
        }
        let mut cameras: BTreeMap<&str, (bool, bool, u64, u64)> = BTreeMap::new();
        for review in incident.reviews.values() {
            let (ongoing, alarm, newest, alert) = cameras.entry(&review.camera).or_default();
            *ongoing |= !review.ended;
            *alarm |= review.alert && armed(&review.camera) && matters(&review.objects);
            *newest = (*newest).max(review.heard);
            if review.alert {
                *alert = (*alert).max(review.heard);
            }
        }
        for (camera, (ongoing, alarm, newest, alert)) in cameras {
            let subject = Subject::Camera(camera.into());
            let watch = self.watches.get(&subject);
            let shown = incident.last_shown(camera);
            let fresh = match watch {
                Some(watch) => newest > watch.begun,
                None => shown.is_none_or(|at| newest > at),
            };
            let is_due = match watch {
                None => fresh || ongoing,
                Some(watch) => {
                    watch.is_due(now, ongoing || fresh, alarm) || watch.missed_alert(alert)
                }
            };
            if is_due {
                let begun = watch.map_or(0, |watch| watch.begun);
                let check = Check {
                    after: watch.map_or(shown.unwrap_or_default(), |watch| watch.seen),
                    sees_alert: alert > 0,
                    ..self.check(&subject, alarm, now)
                };
                due.push((alarm, begun, usize::MAX, check));
            }
        }
        due.sort_by_key(|(alarm, begun, order, _)| (!alarm, *begun, *order));
        due.into_iter().map(|(.., check)| check).collect()
    }

    fn more(
        &self,
        watch: &Watch,
        incident: &Incident,
        cameras: &[String],
        alarm: bool,
        now: u64,
    ) -> Option<(Vec<Still>, bool)> {
        if !watch.found_nothing() {
            return None;
        }
        let found = incident.unasked_pictures(cameras, watch.near, watch.begun);
        let (past, mut late) = if alarm {
            (Vec::new(), Vec::new())
        } else {
            let old = |still: &Still| watch.begun >= still.shows + RECENT;
            found.last_minutes.into_iter().partition(old)
        };
        late.retain(|still| still.saved >= watch.begun);
        late.extend(found.lead_up);
        for (stills, past, asked) in [
            (late, false, watch.asked_late),
            (past, true, watch.asked_past),
        ] {
            let stills = self.usable(stills, past, now);
            if !asked && !stills.is_empty() {
                return Some((stills, past));
            }
        }
        None
    }

    fn usable(&self, mut stills: Vec<Still>, past: bool, now: u64) -> Vec<Still> {
        stills.retain(|still| {
            self.since.is_none_or(|since| still.shows >= since)
                && (past || now < still.shows + RECENT)
        });
        stills
    }

    fn check(&self, subject: &Subject, alarm: bool, now: u64) -> Check {
        let watch = self.watches.get(subject);
        let past = watch.is_some_and(|watch| watch.past);
        let more = watch.map_or_else(Vec::new, |watch| watch.more.clone());
        let more = self.usable(more, past, now);
        Check {
            incident: self.incident.clone(),
            subject: subject.clone(),
            alarm,
            first: watch.is_none_or(|watch| watch.begun == 0),
            period: self.period,
            package: watch.and_then(|watch| watch.package_at(now)),
            only_new: watch.is_some_and(|watch| watch.only_new),
            after: 0,
            past: past && !more.is_empty(),
            more,
            sees_alert: false,
        }
    }

    pub fn begun(&mut self, check: &Check, now: u64) {
        let watch = self
            .watches
            .entry(check.subject.clone())
            .or_insert_with(|| Watch {
                seen: check.after,
                ..Watch::new()
            });
        if !check.more.is_empty() {
            watch.asked_late |= !check.past;
            watch.asked_past |= check.past;
        }
        watch.more = check.more.clone();
        watch.past = check.past;
        watch.stage = Stage::Asking;
        watch.asked = now;
        if check.package.is_none() {
            let expired = watch.package.take().is_some() && now >= watch.begun + GIVE_UP;
            if let Some((since, _)) = &mut watch.failing
                && expired
            {
                *since = now;
            }
            watch.begun = now;
            watch.saw_alert = check.sees_alert;
        }
    }

    pub fn answered(&mut self, check: &Check, stills: &[Still], confirmed: bool, now: u64) -> bool {
        let confirmed = confirmed && self.is_current(check) && !check.past;
        let since = self.since.unwrap_or_default();
        let fresh = |still: &Still| still.shows >= since && now < still.shows + GIVE_UP;
        let counts = confirmed && stills.iter().all(fresh);
        if let Some(watch) = self.watch(check) {
            watch.stage = Stage::Answered {
                at: now,
                confirmed: counts.then(|| now.saturating_sub(watch.asked)),
            };
            watch.failing = None;
            watch.package = None;
            watch.seen = watch.begun;
            watch.only_new = confirmed && !counts;
            if watch.only_new {
                watch.stage = Stage::Waiting;
                watch.more.clear();
            }
            watch.look_again();
        }
        counts
    }

    pub fn is_current(&self, check: &Check) -> bool {
        check.period == self.period
    }

    pub fn start_afresh(&mut self) {
        self.period += 1;
        for watch in self.watches.values_mut() {
            watch.package = None;
            if let Stage::Answered { confirmed, .. } = &mut watch.stage {
                *confirmed = None;
            }
        }
    }

    pub fn failed(&mut self, check: &Check, package: Option<Arc<Package>>, now: u64) {
        let package = package.filter(|_| self.is_current(check));
        if let Some(watch) = self.watch(check) {
            let (since, times) = watch.failing.unwrap_or((now, 0));
            let times = times.saturating_add(1);
            watch.failing = Some((since, times));
            watch.stage = Stage::Failed {
                at: now,
                since,
                times,
            };
            watch.package = package;
            watch.look_again();
        }
    }

    fn watch(&mut self, check: &Check) -> Option<&mut Watch> {
        if check.incident != self.incident {
            return None;
        }
        self.watches.get_mut(&check.subject)
    }

    pub fn dropped(&mut self) {
        for watch in self.watches.values_mut() {
            if watch.stage == Stage::Asking {
                watch.stage = Stage::Waiting;
                watch.look_again();
            }
        }
    }

    pub fn busy(&self, now: u64) -> bool {
        self.watches.values().any(|watch| match watch.stage {
            Stage::Waiting | Stage::Asking => true,
            Stage::Answered { .. } => false,
            Stage::Failed { since, .. } => now < since + GIVE_UP,
        })
    }
}

impl Watch {
    fn new() -> Self {
        Self {
            stage: Stage::Waiting,
            begun: 0,
            seen: 0,
            saw_alert: false,
            asked: 0,
            failing: None,
            package: None,
            again: None,
            order: 0,
            near: false,
            more: Vec::new(),
            past: false,
            only_new: false,
            asked_late: false,
            asked_past: false,
        }
    }

    fn scan(order: usize, near: bool) -> Self {
        Self {
            order,
            near,
            ..Self::new()
        }
    }

    fn package_at(&self, now: u64) -> Option<Arc<Package>> {
        let package = self.package.as_ref()?;
        if now >= self.begun + GIVE_UP {
            return None;
        }
        let counts =
            |still: &Still| self.past || still.shows >= self.begun || now < still.shows + RECENT;
        if package.stills.iter().all(counts) {
            return Some(package.clone());
        }
        let mut recent = (**package).clone();
        recent.stills.retain(counts);
        (!recent.stills.is_empty()).then(|| Arc::new(recent))
    }

    fn look_again(&mut self) {
        if let Some((order, near)) = self.again {
            *self = Self::scan(order, near);
        }
    }

    fn found_nothing(&self) -> bool {
        matches!(
            self.stage,
            Stage::Answered {
                confirmed: None,
                ..
            }
        )
    }

    fn missed_alert(&self, heard: u64) -> bool {
        self.found_nothing() && !self.saw_alert && heard > self.begun
    }

    fn is_due(&self, now: u64, wanted: bool, alarm: bool) -> bool {
        match self.stage {
            Stage::Waiting => true,
            Stage::Asking => false,
            Stage::Answered { at, confirmed } => {
                let gap = match (alarm, confirmed) {
                    (true, None) => AGAIN,
                    (true, Some(took)) => (CONFIRMED_FOR - SPARE)
                        .saturating_sub(took)
                        .clamp(AGAIN, AGAIN_CONFIRMED),
                    (false, _) => AGAIN_QUIETLY,
                };
                wanted && now >= at + gap
            }
            Stage::Failed { at, since, times } => {
                let gap = if alarm {
                    AGAIN
                        .saturating_mul(2u64.saturating_pow(times - 1))
                        .min(LONGEST_RETRY)
                } else {
                    AGAIN_QUIETLY
                };
                now >= at + gap && (wanted || now < since + GIVE_UP)
            }
        }
    }
}

const VEHICLES: [&str; 8] = [
    "car",
    "truck",
    "bus",
    "van",
    "motorcycle",
    "bicycle",
    "school_bus",
    "vehicle",
];

pub fn is_person(label: &str) -> bool {
    label.trim_end_matches("-verified") == "person"
}

pub fn is_vehicle(label: &str) -> bool {
    VEHICLES.contains(&label.trim_end_matches("-verified"))
}

pub fn matters(objects: &[String]) -> bool {
    objects
        .iter()
        .any(|object| is_person(object) || is_vehicle(object))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        frigate::{ReviewEvent, Severity, Stage as Heard},
        incident::{Engine, Still},
        testing::request,
        wire::Request,
    };

    fn event(id: &str, camera: &str, stage: Heard, object: &str) -> ReviewEvent {
        ReviewEvent {
            id: id.into(),
            camera: camera.into(),
            severity: Severity::Alert,
            stage,
            objects: vec![object.into()],
            detections: Vec::new(),
        }
    }

    fn incident(stage: Heard) -> Incident {
        let mut engine = Engine::default();
        engine.review(event("r1", "gate", Heard::New, "person"), 1000, || {
            "a".into()
        });
        engine.review(event("r1", "gate", stage, "person"), 1001, || "a".into());
        engine.take_changed().remove(0)
    }

    fn following(incident: &Incident) -> Checks {
        let mut checks = Checks::default();
        checks.follow(Some(incident));
        checks
    }

    #[test]
    fn an_armed_check_repeats_every_five_seconds_until_it_is_confirmed_or_over() {
        let seen = incident(Heard::Update);
        let mut checks = following(&seen);
        let one = |checks: &Checks, now| checks.due(&seen, now, |_| true).pop();
        let check = one(&checks, 1000).unwrap();
        assert!(check.alarm && check.first && check.package.is_none());
        checks.begun(&check, 1000);
        assert_eq!(one(&checks, 1100), None, "one at a time");
        assert!(checks.busy(1100));
        checks.answered(&check, &[], false, 1008);
        assert_eq!(one(&checks, 1012), None);
        let again = one(&checks, 1013).unwrap();
        assert!(!again.first, "with new pictures");
        checks.begun(&again, 1013);
        checks.answered(&again, &[], true, 1020);
        assert_eq!(one(&checks, 1062), None);
        assert!(one(&checks, 1063).is_some(), "still there");
        let over = incident(Heard::End);
        assert!(checks.due(&over, 1200, |_| true).is_empty());
        assert!(!checks.busy(1200));
    }

    #[test]
    fn a_slow_ai_is_asked_again_before_a_confirmation_runs_out() {
        let seen = incident(Heard::Update);
        for (took, gap) in [(1, 45), (5, 45), (14, 36), (30, 20), (90, 5)] {
            let mut checks = following(&seen);
            let check = checks.due(&seen, 1000, |_| true).remove(0);
            checks.begun(&check, 1000);
            let at = 1000 + took;
            checks.answered(&check, &[], true, at);
            assert!(checks.due(&seen, at + gap - 1, |_| true).is_empty());
            assert_eq!(checks.due(&seen, at + gap, |_| true).len(), 1);
            assert!(took > 50 || gap + took < CONFIRMED_FOR);
        }
    }

    #[test]
    fn what_was_taken_before_starting_afresh_does_not_count() {
        let seen = incident(Heard::Update);
        let mut checks = following(&seen);
        let package = Arc::new(Package {
            requests: 0,
            stills: Vec::new(),
            evidence: "old".into(),
        });
        let check = checks.due(&seen, 1000, |_| true).remove(0);
        checks.begun(&check, 1000);
        checks.failed(&check, Some(package.clone()), 1001);
        checks.start_afresh();
        let again = checks.due(&seen, 1006, |_| true).remove(0);
        assert!(again.package.is_none() && checks.is_current(&again));
        checks.begun(&again, 1006);
        checks.start_afresh();
        assert!(!checks.is_current(&again));
        checks.failed(&again, Some(package), 1010);
        let last = checks.due(&seen, 1020, |_| true).remove(0);
        assert!(last.package.is_none(), "it failed under way");
        checks.begun(&last, 1020);
        checks.start_afresh();
        checks.answered(&last, &[], true, 1030);
        assert_eq!(checks.due(&seen, 1035, |_| true).len(), 1, "soon again");
    }

    #[test]
    fn a_second_alarm_or_request_during_a_scan_gets_one_look_of_its_own() {
        let seen = incident(Heard::End);
        let cameras = ["yard".to_string()];
        let ends = ["answered", "failed", "dropped"];
        for (end, alarm) in ends.into_iter().flat_map(|end| [(end, true), (end, false)]) {
            let mut checks = following(&seen);
            let scans = |checks: &Checks, at| -> Vec<Check> {
                let mut due = checks.due(&seen, at, |_| true);
                due.retain(|check| matches!(check.subject, Subject::Scan { .. }));
                due
            };
            checks.scan(&cameras, &[], alarm);
            let first = scans(&checks, 1003).remove(0);
            checks.begun(&first, 1003);
            for at in 1004..1007 {
                checks.scan(&cameras, &[], alarm);
                assert!(scans(&checks, at).is_empty(), "one at a time");
            }
            let package = Some(Arc::new(Package {
                requests: 0,
                stills: Vec::new(),
                evidence: "the first alarm".into(),
            }));
            match end {
                "answered" => assert!(checks.answered(&first, &[], true, 1010)),
                "failed" => checks.failed(&first, package, 1010),
                _ => checks.dropped(),
            }
            assert!(checks.busy(1010));
            let second = scans(&checks, 1010);
            assert_eq!(second.len(), 1, "{end}, {alarm}");
            assert!(
                second[0].alarm == alarm && second[0].package.is_none(),
                "{end}, {alarm}"
            );
            checks.begun(&second[0], 1010);
            checks.answered(&second[0], &[], false, 1020);
            assert!(scans(&checks, 2000).is_empty(), "four, two looks");
        }
    }

    #[test]
    fn a_request_during_a_look_keeps_its_own_nearest_camera() {
        let cameras = ["gate".to_string()];
        let mut engine = Engine::default();
        engine.before = 5;
        engine.request(&cameras, &request("Gate beam"), 1000, || "a".into());
        let mut checks = following(engine.open().unwrap());
        let scan = |checks: &Checks, engine: &Engine, at| {
            checks.due(engine.open().unwrap(), at, |_| false).pop()
        };
        let first = scan(&checks, &engine, 1003).unwrap();
        checks.begun(&first, 1003);
        let near = Request {
            near: cameras.to_vec(),
            ..request("Window")
        };
        engine.request(&cameras, &near, 1010, || "a".into());
        checks.scan(&cameras, &cameras, false);
        checks.answered(&first, &[], false, 1012);
        let second = scan(&checks, &engine, 1013).unwrap();
        checks.begun(&second, 1013);
        checks.answered(&second, &[], false, 1020);
        while let Some((id, shot)) = engine.next_shot(1021) {
            let still = Still {
                token: format!("{:?}", shot.at),
                camera: "gate".into(),
                shows: shot.at.unwrap_or(1021),
                saved: 1021,
                close: false,
            };
            engine.shot_saved(&id, &shot, still);
        }
        assert!(scan(&checks, &engine, 1022).is_some(), "with its lead-up");
    }

    #[test]
    fn an_unarmed_check_waits_a_minute() {
        let seen = incident(Heard::Update);
        let mut checks = following(&seen);
        let check = checks.due(&seen, 1000, |_| false).remove(0);
        assert!(!check.alarm);
        checks.begun(&check, 1000);
        checks.answered(&check, &[], false, 1008);
        assert!(checks.due(&seen, 1067, |_| false).is_empty());
        assert_eq!(checks.due(&seen, 1068, |_| false).len(), 1);
        assert_eq!(checks.due(&seen, 1013, |_| true).len(), 1, "then armed");
    }

    #[test]
    fn a_failure_is_tried_again_with_the_same_pictures() {
        let over = incident(Heard::End);
        let mut checks = following(&over);
        let check = checks.due(&over, 1000, |_| true).remove(0);
        let package = Arc::new(Package {
            requests: 0,
            stills: Vec::new(),
            evidence: "the same".into(),
        });
        let mut at = 1000;
        for gap in [5, 10, 20, 40, 60, 60] {
            checks.begun(&check, at);
            checks.failed(&check, Some(package.clone()), at);
            assert!(checks.due(&over, at + gap - 1, |_| true).is_empty());
            at += gap;
            let again = checks.due(&over, at, |_| true).remove(0);
            assert_eq!(again.package.as_deref(), Some(&*package));
        }
        assert!(checks.busy(1599), "late, but still worth an answer");
        assert!(!checks.busy(1600));
        assert!(checks.due(&over, 1600, |_| true).is_empty());
    }

    #[test]
    fn pictures_of_ten_minutes_old_make_way_for_new_ones() {
        let seen = incident(Heard::Update);
        let over = incident(Heard::End);
        let mut checks = following(&seen);
        let shows = |at: u64| {
            Some(Arc::new(Package {
                requests: 0,
                stills: vec![Still {
                    token: at.to_string(),
                    camera: "gate".into(),
                    shows: at,
                    saved: at,
                    close: false,
                }],
                evidence: String::new(),
            }))
        };
        let first = checks.due(&seen, 1000, |_| true).remove(0);
        checks.begun(&first, 1000);
        checks.failed(&first, shows(1000), 1005);
        let same = checks.due(&seen, 1599, |_| true).remove(0);
        assert_eq!(same.package, shows(1000), "late, but still of use");
        let new = checks.due(&seen, 1600, |_| true).remove(0);
        assert_eq!(new.package, None, "whoever that was has left");
        checks.begun(&new, 1600);
        checks.failed(&new, shows(1600), 1605);
        let again = checks.due(&over, 1700, |_| true).remove(0);
        assert_eq!(again.package, shows(1600), "new pictures get ten minutes");
        assert!(checks.busy(2199) && !checks.busy(2205));
        assert!(checks.due(&over, 2205, |_| true).is_empty());
    }

    #[test]
    fn a_frigate_without_pictures_is_not_asked_for_ever() {
        let over = incident(Heard::End);
        let mut checks = following(&over);
        let check = checks.due(&over, 1000, |_| true).remove(0);
        for at in (1000..1600).step_by(60) {
            checks.begun(&check, at);
            checks.failed(&check, None, at);
        }
        assert!(checks.due(&over, 1600, |_| true).is_empty() && !checks.busy(1600));
    }

    #[test]
    fn a_detection_that_becomes_an_alert_gets_its_look_when_it_does() {
        for same in [true, false] {
            let mut engine = Engine::default();
            let mut hear = |id: &str, severity, stage, at| {
                let heard = ReviewEvent {
                    severity,
                    ..event(id, "gate", stage, "person")
                };
                engine.review(heard, at, || "a".into());
                engine.open().unwrap().clone()
            };
            let street = hear("r1", Severity::Detection, Heard::New, 1000);
            let mut checks = following(&street);
            let look = |checks: &mut Checks, seen: &Incident, at| {
                let due = checks.due(seen, at, |_| false);
                for check in &due {
                    checks.begun(check, at);
                    checks.answered(check, &[], false, at + 9);
                }
                due.len()
            };
            assert_eq!(look(&mut checks, &street, 1000), 1);
            let more = hear("r1", Severity::Detection, Heard::Update, 1012);
            assert_eq!(look(&mut checks, &more, 1012), 0, "nothing new");
            let alert = if same { "r1" } else { "r2" };
            hear(alert, Severity::Alert, Heard::Update, 1015);
            let over = hear(alert, Severity::Alert, Heard::End, 1025);
            assert_eq!(look(&mut checks, &over, 1025), 1, "also when it is over");
            assert_eq!(look(&mut checks, &over, 1039), 0);
            let next = hear("r3", Severity::Alert, Heard::New, 1040);
            assert_eq!(look(&mut checks, &next, 1040), 0, "a minute apart again");
            assert_eq!(look(&mut checks, &next, 1094), 1);
        }
    }

    #[test]
    fn an_alert_after_a_request_was_looked_at_gets_a_look_of_its_own() {
        for (heard, looks) in [(1060, 1), (1001, 0)] {
            let cameras = ["yard".to_string(), "side".to_string()];
            let mut engine = Engine::default();
            engine.request(&cameras, &request("Gate beam"), 1000, || "a".into());
            let mut checks = following(engine.open().unwrap());
            let scan = checks
                .due(engine.open().unwrap(), 1003, |_| false)
                .remove(0);
            checks.begun(&scan, 1003);
            if heard < 1003 {
                engine.review(
                    event("r1", "yard", Heard::New, "person"),
                    heard,
                    String::new,
                );
            }
            let still = |camera: &str| Still {
                token: camera.into(),
                camera: camera.into(),
                shows: 1005,
                saved: 1005,
                close: false,
            };
            let answer = crate::security::incident::Assessed {
                about: None,
                result: crate::security::Assessment::failed(1010, String::new(), String::new()),
                evidence: String::new(),
                stills: vec![still("yard"), still("side")],
            };
            engine.assessed("a", answer, 1010);
            checks.answered(&scan, &[], false, 1010);
            engine.review(
                event("r1", "yard", Heard::New, "person"),
                heard,
                String::new,
            );
            engine.review(event("r1", "yard", Heard::End, "person"), 1065, String::new);
            let due = checks.due(engine.open().unwrap(), 1080, |_| false);
            assert_eq!(due.len(), looks, "heard at {heard}");
            for check in due {
                checks.begun(&check, 1080);
                checks.answered(&check, &[], false, 1090);
            }
            let due = checks.due(engine.open().unwrap(), 2000, |_| false);
            assert!(due.is_empty(), "once");
        }
    }

    fn save_shots(engine: &mut Engine, saved: u64) {
        while let Some((id, shot)) = engine.next_shot(saved) {
            let shows = shot.at.unwrap_or(saved);
            let still = Still {
                token: format!("{}-{shows}", shot.camera),
                camera: shot.camera.clone(),
                shows,
                saved,
                close: false,
            };
            engine.shot_saved(&id, &shot, still);
        }
    }

    #[test]
    fn a_request_waits_for_its_pictures_also_in_an_open_incident() {
        let cameras = ["gate".to_string()];
        let mut engine = Engine::default();
        let mut checks = Checks::default();
        let ask = |engine: &mut Engine, checks: &mut Checks, at| {
            engine.request(&cameras, &request("Gate beam"), at, || "a".into());
            checks.follow(engine.open());
            checks.scan(&cameras, &[], false);
        };
        let due = |engine: &Engine, checks: &Checks, at| {
            !checks.due(engine.open().unwrap(), at, |_| false).is_empty()
        };
        ask(&mut engine, &mut checks, 1000);
        save_shots(&mut engine, 1000);
        ask(&mut engine, &mut checks, 1060);
        assert!(!due(&engine, &checks, 1060), "its pictures come first");
        assert!(due(&engine, &checks, 1063), "three seconds at most");
        save_shots(&mut engine, 1061);
        assert!(due(&engine, &checks, 1061), "they are in");
        for at in 1100..1103 {
            ask(&mut engine, &mut checks, at);
        }
        assert!(due(&engine, &checks, 1103), "a beam that keeps tripping");
    }

    #[test]
    fn pictures_of_the_last_minutes_that_come_late_get_one_more_question() {
        let cameras = ["gate", "yard"].map(String::from);
        for (late, confirmed, looks) in [(true, false, 1), (true, true, 0), (false, false, 0)] {
            let mut engine = Engine::default();
            let asked = Request {
                minutes: 5,
                ..request("Gate beam")
            };
            engine.request(&cameras, &asked, 1000, || "a".into());
            let mut checks = following(engine.open().unwrap());
            if !late {
                save_shots(&mut engine, 1002);
            }
            let first = checks
                .due(engine.open().unwrap(), 1003, |_| false)
                .remove(0);
            checks.begun(&first, 1003);
            checks.answered(&first, &[], confirmed, 1010);
            assert!(
                !late
                    || checks
                        .due(engine.open().unwrap(), 1011, |_| false)
                        .is_empty()
            );
            save_shots(&mut engine, 1012);
            let due = checks.due(engine.open().unwrap(), 1012, |_| false);
            assert_eq!(due.len(), looks, "late: {late}, confirmed: {confirmed}");
            for check in &due {
                checks.begun(check, 1012);
                checks.answered(check, &[], false, 1020);
            }
            let due = checks.due(engine.open().unwrap(), 1100, |_| false);
            assert!(due.is_empty(), "only once");
        }
    }

    #[test]
    fn only_people_and_vehicles_are_alarm_checks() {
        let mut engine = Engine::default();
        for (id, camera, object) in [
            ("r1", "gate", "dog"),
            ("r2", "drive", "car"),
            ("r3", "yard", "person-verified"),
        ] {
            engine.review(event(id, camera, Heard::New, object), 1000, || "a".into());
        }
        let seen = engine.take_changed().remove(0);
        let due = following(&seen).due(&seen, 1000, |camera| camera != "yard");
        let alarms: Vec<_> = due.iter().map(|check| check.alarm).collect();
        assert_eq!(alarms, [true, false, false]);
        assert_eq!(due[0].subject, Subject::Camera("drive".into()));
    }

    #[test]
    fn the_nearest_camera_is_asked_first_and_once_more_with_its_lead_up() {
        let cameras: Vec<String> = [
            "back", "bins", "braai", "drive", "front", "door", "garage", "gate",
        ]
        .map(String::from)
        .into();
        let asked = Request {
            near: vec!["gate".into()],
            ..request("Gate beam")
        };
        let still = |shows: u64| Still {
            token: shows.to_string(),
            camera: "gate".into(),
            shows,
            saved: 1000,
            close: false,
        };
        let subjects = |due: &[Check]| -> Vec<Vec<String>> {
            due.iter()
                .map(|check| match &check.subject {
                    Subject::Scan { cameras, .. } => cameras.clone(),
                    Subject::Camera(camera) => vec![camera.clone()],
                })
                .collect()
        };
        for confirmed in [false, true] {
            let mut engine = Engine::default();
            engine.before = 5;
            engine.request(&cameras, &asked, 1000, || "a".into());
            let mut seen = engine.open().unwrap().clone();
            let mut checks = following(&seen);
            let due = checks.due(&seen, 1003, |_| false);
            assert_eq!(
                subjects(&due),
                [&cameras[7..], &cameras[..6], &cameras[6..7]]
            );
            for check in &due {
                checks.begun(check, 1003);
                checks.answered(check, &[], confirmed, 1010);
            }
            assert!(checks.due(&seen, 1012, |_| false).is_empty());
            while let Some((id, shot)) = engine.next_shot(1015) {
                let shows = shot.at.unwrap_or(1001);
                engine.shot_saved(&id, &shot, still(shows));
            }
            seen = engine.open().unwrap().clone();
            let again = checks.due(&seen, 1016, |_| false);
            if confirmed {
                assert!(again.is_empty(), "it is known already");
                continue;
            }
            assert_eq!(subjects(&again), [&cameras[7..]]);
            checks.begun(&again[0], 1016);
            assert!(checks.due(&seen, 1017, |_| false).is_empty());
            checks.answered(&again[0], &[], false, 1020);
            assert!(checks.due(&seen, 2000, |_| false).is_empty(), "only once");
        }
    }

    #[test]
    fn a_scan_covers_every_camera_once_and_is_picked_up_after_a_restart() {
        let cameras: Vec<String> = (0..8).map(|n| format!("camera_{n}")).collect();
        let mut engine = Engine::default();
        engine.request(&cameras, &request("Gate beam"), 1000, || "a".into());
        let asked = engine.take_changed().remove(0);
        let mut checks = following(&asked);
        assert!(
            checks.due(&asked, 1000, |_| false).is_empty(),
            "its pictures come first"
        );
        let due = checks.due(&asked, 1003, |_| false);
        assert_eq!(due.len(), 2);
        for check in &due {
            assert!(!check.alarm);
            checks.begun(check, 1003);
            checks.answered(check, &[], false, 1010);
        }
        assert!(checks.due(&asked, 2000, |_| false).is_empty());
        checks.scan(&cameras[..1], &[], true);
        assert!(checks.due(&asked, 2000, |_| false)[0].alarm);
        checks.follow(None);
        assert!(!checks.busy(2000));
    }
}
