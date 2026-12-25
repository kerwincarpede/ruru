use super::{
    What,
    frigate::{PastReview, Track},
    incident::{Delivery, Response, Shot, Still},
    post::{Post, Send},
    report::{Channel, Report, Written},
};

const LIFE: u64 = 24 * 60 * 60;
const MAX_WAIT: u64 = 15 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Events,
    Stills,
    Words,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Turn {
    After,
    Interrupted,
    Next,
}

#[derive(Debug)]
struct Job {
    report: Report,
    stage: Stage,
    shots: Vec<Shot>,
    moments: Vec<Shot>,
    turn: Turn,
}

impl Job {
    fn new(report: Report) -> Self {
        Self {
            report,
            stage: Stage::Events,
            shots: Vec::new(),
            moments: Vec::new(),
            turn: Turn::After,
        }
    }

    fn settled(&self) -> bool {
        self.report.written.is_some() && self.report.sends.iter().all(Send::is_settled)
    }
}

fn sum_up(report: &mut Report) {
    if let Some(to) = &report.people {
        report.sends[Channel::Gotify as usize].state = to.outcome();
    }
}

#[derive(Debug, Default)]
pub struct Reporter {
    jobs: Vec<Job>,
    last: Option<Report>,
    changed: Vec<String>,
    pub holding: bool,
}

impl Reporter {
    pub fn resume(saved: Vec<Report>) -> Self {
        let mut reporter = Self::default();
        for mut report in saved {
            for send in &mut report.sends {
                if send.state == Delivery::Sending {
                    send.state = Delivery::Sent;
                    reporter.changed.push(report.id.clone());
                }
            }
            if report.people.as_mut().is_some_and(Post::resume) {
                sum_up(&mut report);
                reporter.changed.push(report.id.clone());
            }
            reporter.finished(&report);
            if report.written.is_none() {
                report.events.retain(|event| event.camera.is_empty());
                report.no_events = None;
            }
            reporter.jobs.push(Job::new(report));
        }
        reporter.jobs.sort_by_key(|job| job.report.created);
        reporter
    }

    fn finished(&mut self, report: &Report) {
        let at = |report: &Report| report.written.as_ref().map(|written| written.at);
        if at(report).is_some() && at(report) >= self.last.as_ref().and_then(at) {
            self.last = Some(report.clone());
        }
    }

    fn job(&mut self, id: &str) -> Option<&mut Job> {
        let job = self.jobs.iter_mut().find(|job| job.report.id == id)?;
        self.changed.push(id.into());
        Some(job)
    }

    pub fn add(&mut self, report: Report) {
        self.jobs.retain(|job| job.report.id != report.id);
        self.changed.push(report.id.clone());
        self.jobs.push(Job::new(report));
    }

    pub fn busy_with(&self, title: &str) -> bool {
        self.jobs.iter().any(|job| {
            job.report.recent && job.report.written.is_none() && job.report.title == title
        })
    }

    pub fn take_changed(&mut self) -> Vec<Report> {
        let changed = std::mem::take(&mut self.changed);
        let out = self
            .jobs
            .iter()
            .map(|job| &job.report)
            .filter(|report| changed.contains(&report.id))
            .cloned()
            .collect();
        self.jobs.retain(|job| !job.settled());
        out
    }

    fn current(&self, stage: Stage) -> Option<&Job> {
        self.jobs
            .iter()
            .find(|job| job.report.written.is_none())
            .filter(|job| job.stage == stage)
    }

    pub fn gathering(&self) -> Option<(&str, What)> {
        let what = |stage| match stage {
            Stage::Events => Some(What::Events),
            Stage::Stills => Some(What::Pictures),
            Stage::Words => None,
        };
        let job = self.jobs.iter().find(|job| job.report.written.is_none())?;
        Some((&job.report.id, what(job.stage)?))
    }

    pub fn wants_events(&self) -> Option<&Report> {
        self.current(Stage::Events).map(|job| &job.report)
    }

    pub fn events(&mut self, id: &str, found: Result<Vec<PastReview>, String>, tracks: Vec<Track>) {
        if let Some(job) = self.job(id).filter(|job| job.stage == Stage::Events) {
            job.report.add_events(found);
            job.report.add_tracks(tracks);
            job.moments = job.report.moments();
            job.shots = job.report.wanted(&job.moments);
            job.stage = Stage::Stills;
            job.go_on();
        }
    }

    pub fn next_shot(&self) -> Option<(String, Shot)> {
        let job = self.current(Stage::Stills)?;
        Some((job.report.id.clone(), job.shots.first()?.clone()))
    }

    pub fn wants(&self, id: &str, shot: &Shot) -> bool {
        self.jobs
            .iter()
            .any(|job| job.report.id == id && job.shots.contains(shot))
    }

    pub fn shot(&mut self, id: &str, shot: &Shot, still: Option<Still>) {
        if let Some(job) = self.job(id) {
            job.shots.retain(|waiting| waiting != shot);
            match &shot.closeup {
                Some(track) => {
                    if let Some(track) = job.report.tracks.iter_mut().find(|t| t.id == *track) {
                        track.closeup = still;
                    }
                }
                None => {
                    job.report.stills.extend(still);
                    job.report.stills.sort_by_key(|still| still.shows);
                }
            }
            job.go_on();
        }
    }

    pub fn wants_words(&self) -> Option<&Report> {
        self.current(Stage::Words).map(|job| &job.report)
    }

    pub fn interrupt(&mut self, id: &str) -> bool {
        self.jobs
            .iter_mut()
            .find(|job| job.report.id == id && job.turn == Turn::After)
            .map(|job| job.turn = Turn::Interrupted)
            .is_some()
    }

    pub fn went_after(&mut self) {
        if let Some(id) = self.wants_words().map(|report| report.id.clone())
            && let Some(job) = self.jobs.iter_mut().find(|job| job.report.id == id)
        {
            job.turn = Turn::Next;
        }
    }

    pub fn is_next(&self) -> bool {
        self.current(Stage::Words)
            .is_some_and(|job| job.turn == Turn::Next)
    }

    pub fn written(&mut self, id: &str, written: Written) {
        if let Some(job) = self.job(id) {
            job.report.written = Some(written);
            let report = job.report.clone();
            self.finished(&report);
        }
    }

    pub fn tick(&mut self, now: u64, off: impl Fn(Channel) -> bool, people: &[String]) {
        for job in &mut self.jobs {
            if job.report.written.is_none() {
                continue;
            }
            let old = now >= job.report.created + LIFE;
            if !self.holding
                && job.report.sends[Channel::Gotify as usize].state == Delivery::Waiting
            {
                let people = if old || off(Channel::Gotify) {
                    &[]
                } else {
                    people
                };
                let new = job.report.people.is_none();
                let to = job.report.people.get_or_insert_with(|| Post::to(people));
                if to.keep(people) || new {
                    sum_up(&mut job.report);
                    self.changed.push(job.report.id.clone());
                }
            }
            for channel in [Channel::Email, Channel::HomeAssistant] {
                let send = &mut job.report.sends[channel as usize];
                if send.state == Delivery::Waiting && (old || off(channel)) {
                    send.state = Delivery::Dropped;
                    self.changed.push(job.report.id.clone());
                }
            }
        }
    }

    pub fn start_send(
        &mut self,
        person: &str,
        now: u64,
        held: impl Fn(&str) -> bool,
    ) -> Option<Report> {
        let job = self.jobs.iter_mut().find(|job| {
            let to = job.report.people.as_ref().and_then(|to| to.get(person));
            to.is_some_and(|send| send.is_ready(now)) && !held(&job.report.id)
        })?;
        job.report.people.as_mut()?.begin(person);
        self.changed.push(job.report.id.clone());
        Some(job.report.clone())
    }

    pub fn sent(&mut self, person: &str, id: &str, delivered: bool, now: u64) {
        if let Some(job) = self.job(id)
            && let Some(to) = &mut job.report.people
        {
            to.done(person, delivered, now, MAX_WAIT);
            sum_up(&mut job.report);
        }
    }

    pub fn start_mail(&mut self, now: u64) -> Option<Report> {
        let email = Channel::Email as usize;
        let job = self
            .jobs
            .iter_mut()
            .find(|job| job.report.written.is_some() && job.report.sends[email].is_ready(now))?;
        job.report.sends[email].state = Delivery::Sending;
        self.changed.push(job.report.id.clone());
        Some(job.report.clone())
    }

    pub fn mailed(&mut self, id: &str, delivered: bool, now: u64) {
        if let Some(job) = self.job(id) {
            job.report.sends[Channel::Email as usize].done(delivered, now, MAX_WAIT);
        }
    }

    pub fn last(&self) -> Option<&Report> {
        self.last.as_ref()
    }

    pub fn wants_picture(&self) -> Option<&str> {
        let id = &self.last.as_ref()?.id;
        self.jobs
            .iter()
            .find(|job| job.report.id == *id)
            .filter(|job| {
                job.report.sends[Channel::HomeAssistant as usize].state == Delivery::Waiting
            })
            .map(|_| id.as_str())
    }

    pub fn shown(&mut self, id: &str) {
        let Some(at) = self.jobs.iter().position(|job| job.report.id == id) else {
            return;
        };
        for job in &mut self.jobs[..=at] {
            let send = &mut job.report.sends[Channel::HomeAssistant as usize];
            if job.report.written.is_some() && send.state == Delivery::Waiting {
                send.state = if job.report.id == id {
                    Delivery::Sent
                } else {
                    Delivery::Dropped
                };
                self.changed.push(job.report.id.clone());
            }
        }
    }

    pub fn respond(&mut self, id: &str, response: &Response) -> bool {
        if let Some(last) = self.last.as_mut().filter(|last| last.id == id) {
            response.clone().keep(&mut last.responses);
        }
        self.job(id)
            .map(|job| response.clone().keep(&mut job.report.responses))
            .is_some()
    }

    pub fn forget(&mut self, id: &str, saved: impl FnOnce() -> Vec<Report>) -> bool {
        self.jobs.retain(|job| job.report.id != id);
        if self.last.as_ref().is_none_or(|last| last.id != id) {
            return false;
        }
        self.last = None;
        for report in saved() {
            self.finished(&report);
        }
        true
    }

    pub fn ids(&self) -> Vec<String> {
        let last = self.last.iter().map(|last| last.id.clone());
        let mut ids: Vec<String> = self.jobs.iter().map(|job| job.report.id.clone()).collect();
        ids.extend(last);
        ids
    }

    pub fn abandon(&mut self) {
        for job in &mut self.jobs {
            job.report.written.get_or_insert_with(|| {
                Written::failed("The security agent was turned off.".into(), String::new())
            });
            if let Some(to) = &mut job.report.people {
                to.keep(&[]);
            }
            for send in &mut job.report.sends {
                if send.state != Delivery::Sent {
                    send.state = Delivery::Dropped;
                }
            }
            self.changed.push(job.report.id.clone());
        }
    }
}

impl Job {
    fn go_on(&mut self) {
        if self.stage == Stage::Stills && self.shots.is_empty() {
            self.report.keep_moments(&self.moments);
            self.stage = Stage::Words;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::report::tests::{finished, incident, still, track};

    fn waiting() -> Report {
        Report::of_incident(&incident(), 1200)
    }

    fn written(reporter: &mut Reporter, id: &str) {
        reporter.events(id, Ok(Vec::new()), Vec::new());
        assert_eq!(reporter.wants_words().unwrap().id, id);
        reporter.written(id, finished().written.unwrap());
    }

    fn none_off(_: Channel) -> bool {
        false
    }

    fn both() -> [String; 2] {
        ["kim", "sam"].map(String::from)
    }

    fn send(reporter: &mut Reporter, person: &str, now: u64) -> Option<Report> {
        reporter.start_send(person, now, |_| false)
    }

    #[test]
    fn a_report_is_written_then_sent_once_over_each_channel() {
        let mut reporter = Reporter::default();
        reporter.add(waiting());
        reporter.tick(1200, none_off, &both());
        assert!(send(&mut reporter, "kim", 1200).is_none());
        written(&mut reporter, "1000-ab");
        reporter.tick(1210, none_off, &both());
        assert!(
            reporter
                .start_send("kim", 1210, |id| id == "1000-ab")
                .is_none(),
            "the incident's messages go first"
        );
        assert!(send(&mut reporter, "kim", 1210).is_some());
        reporter.sent("kim", "1000-ab", false, 1210);
        assert!(send(&mut reporter, "sam", 1211).is_some(), "at once");
        reporter.sent("sam", "1000-ab", true, 1211);
        assert!(reporter.start_mail(1211).is_some());
        reporter.mailed("1000-ab", true, 1211);
        assert!(reporter.start_mail(1211).is_none());
        assert!(send(&mut reporter, "sam", 1212).is_none(), "once");
        assert!(send(&mut reporter, "kim", 1211).is_none());
        assert!(send(&mut reporter, "kim", 1212).is_some());

        let saved = reporter.take_changed();
        let mut reporter = Reporter::resume(saved);
        reporter.tick(1300, none_off, &both());
        assert!(send(&mut reporter, "kim", 9999).is_none());
        assert_eq!(reporter.wants_picture(), Some("1000-ab"));
        reporter.shown("1000-ab");
        assert!(reporter.wants_picture().is_none());
        reporter.take_changed();
        assert!(reporter.jobs.is_empty() && reporter.last().is_some());
    }

    #[test]
    fn channels_that_are_off_and_old_reports_are_given_up() {
        let mut reporter = Reporter::default();
        reporter.add(waiting());
        written(&mut reporter, "1000-ab");
        reporter.tick(1300, |channel| channel == Channel::Gotify, &both());
        assert!(send(&mut reporter, "kim", 1300).is_none());
        assert!(reporter.start_mail(1300).is_some());
        reporter.mailed("1000-ab", false, 1300);
        reporter.tick(1210 + LIFE, none_off, &both());
        assert!(reporter.start_mail(1210 + LIFE).is_none());
        assert!(reporter.wants_picture().is_none());
    }

    #[test]
    fn recent_events_fetch_their_stills_and_one_report_is_written_at_a_time() {
        let recent = Report::on_recent("1100-a".into(), "x", vec!["yard".into()], 10, &[], 1100);
        let mut reporter = Reporter::default();
        reporter.add(recent);
        reporter.add(waiting());
        assert!(reporter.busy_with("Last 10 minutes at x"));
        assert_eq!(reporter.wants_events().unwrap().id, "1100-a");
        reporter.events("1100-a", Err("Frigate is down.".into()), Vec::new());
        let mut taken = 0;
        while let Some((id, shot)) = reporter.next_shot() {
            assert!(reporter.wants(&id, &shot));
            let still = (taken > 0).then(|| still("yard", 1000 - taken));
            reporter.shot(&id, &shot, still);
            taken += 1;
        }
        assert_eq!(taken, 4);
        assert_eq!(reporter.wants_words().unwrap().stills.len(), 3);
        assert!(reporter.interrupt("1100-a") && !reporter.interrupt("1100-a"));
        assert!(!reporter.is_next(), "the live one goes first");
        reporter.went_after();
        assert!(reporter.is_next() && !reporter.interrupt("1100-a"));
        reporter.written("1100-a", Written::failed("No AI.".into(), String::new()));
        assert_eq!(reporter.wants_events().unwrap().id, "1000-ab");
    }

    #[test]
    fn a_deleted_report_gives_its_place_to_the_one_before() {
        let mut older = finished();
        older.id = "900-ab".into();
        older.written.as_mut().unwrap().at = 950;
        let mut reporter = Reporter::resume(vec![finished(), older.clone()]);
        assert_eq!(reporter.last().unwrap().id, "1000-ab");
        assert!(reporter.forget("1000-ab", || vec![older]));
        assert_eq!(reporter.last().unwrap().id, "900-ab");
        assert!(!reporter.forget("1000-ab", Vec::new));
    }

    #[test]
    fn showing_a_report_gives_up_only_those_before_it() {
        let mut reporter = Reporter::default();
        for id in ["900-ab", "1000-ab", "1100-ab"] {
            let mut report = waiting();
            report.id = id.into();
            reporter.add(report);
            written(&mut reporter, id);
        }
        reporter.shown("1000-ab");
        let states: Vec<_> = reporter
            .jobs
            .iter()
            .map(|job| job.report.sends[Channel::HomeAssistant as usize].state)
            .collect();
        assert_eq!(
            states,
            [Delivery::Dropped, Delivery::Sent, Delivery::Waiting]
        );
        assert_eq!(reporter.wants_picture(), Some("1100-ab"));
    }

    #[test]
    fn turned_off_nothing_is_sent_later() {
        let mut reporter = Reporter::default();
        reporter.add(waiting());
        reporter.abandon();
        let saved = reporter.take_changed();
        assert_eq!(saved[0].level(), "Not assessed");
        assert!(send(&mut reporter, "kim", 9999).is_none());
    }

    #[test]
    fn someone_removed_gets_no_report_and_holds_none_up() {
        let mut reporter = Reporter::default();
        reporter.add(waiting());
        written(&mut reporter, "1000-ab");
        reporter.tick(1210, none_off, &both());
        assert!(send(&mut reporter, "sam", 1210).is_some());
        reporter.sent("sam", "1000-ab", true, 1210);
        reporter.tick(1211, none_off, &both()[1..]);
        assert!(send(&mut reporter, "kim", 1211).is_none());
        let gotify = &reporter.jobs[0].report.sends[Channel::Gotify as usize];
        assert_eq!(gotify.state, Delivery::Sent);
    }

    #[test]
    fn a_report_waits_for_the_close_ups_and_moments_frigate_followed() {
        let mut reporter = Reporter::default();
        let mut report = waiting();
        report.stills = vec![still("yard", 1001), still("yard", 1150)];
        let id = report.id.clone();
        reporter.add(report);
        let mut track = track("9.a", "yard", 1000, 1010);
        track.closeup = None;
        reporter.events(&id, Ok(Vec::new()), vec![track]);
        assert_eq!(reporter.gathering(), Some((id.as_str(), What::Pictures)));
        let mut taken = 0;
        while let Some((_, shot)) = reporter.next_shot() {
            let picture = still("yard", shot.at.unwrap());
            reporter.shot(&id, &shot, Some(picture));
            taken += 1;
        }
        let report = reporter.wants_words().unwrap();
        assert_eq!(taken, 5, "a close-up and four moments");
        assert_eq!(report.tracks[0].closeup, Some(still("yard", 1010)));
        let times: Vec<_> = report.stills.iter().map(|still| still.shows).collect();
        let kept = [1001, 1005, 1010, 1015, 1025];
        assert_eq!(times, kept, "the one at the alarm and what was followed");
    }
}
