use super::{
    What,
    frigate::PastReview,
    incident::{Delivery, Response, Shot, Still},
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
    turn: Turn,
}

impl Job {
    fn new(report: Report) -> Self {
        Self {
            report,
            stage: Stage::Events,
            shots: Vec::new(),
            turn: Turn::After,
        }
    }

    fn settled(&self) -> bool {
        self.report.written.is_some() && self.report.sends.iter().all(settled)
    }
}

fn settled(send: &super::report::Send) -> bool {
    matches!(send.state, Delivery::Sent | Delivery::Dropped)
}

#[derive(Debug, Default)]
pub struct Reporter {
    jobs: Vec<Job>,
    last: Option<Report>,
    changed: Vec<String>,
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

    pub fn events(&mut self, id: &str, found: Result<Vec<PastReview>, String>) {
        if let Some(job) = self.job(id).filter(|job| job.stage == Stage::Events) {
            job.report.add_events(found);
            if job.report.recent {
                job.shots = job.report.shots();
            }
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
            job.report.stills.extend(still);
            job.report.stills.sort_by_key(|still| still.shows);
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

    pub fn tick(&mut self, now: u64, off: impl Fn(Channel) -> bool) {
        for job in &mut self.jobs {
            if job.report.written.is_none() {
                continue;
            }
            let old = now >= job.report.created + LIFE;
            for channel in Channel::ALL {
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
        now: u64,
        held: impl Fn(&str) -> bool,
    ) -> Option<(Channel, Report)> {
        let (job, channel) = self
            .jobs
            .iter_mut()
            .filter(|job| job.report.written.is_some() && !held(&job.report.id))
            .find_map(|job| {
                let channel = [Channel::Gotify, Channel::Email]
                    .into_iter()
                    .find(|channel| {
                        let send = &job.report.sends[*channel as usize];
                        send.state == Delivery::Waiting && now >= send.retry_at
                    })?;
                Some((job, channel))
            })?;
        job.report.sends[channel as usize].state = Delivery::Sending;
        self.changed.push(job.report.id.clone());
        Some((channel, job.report.clone()))
    }

    pub fn sent(&mut self, id: &str, channel: Channel, delivered: bool, now: u64) {
        let Some(job) = self.job(id) else { return };
        let send = &mut job.report.sends[channel as usize];
        if delivered {
            send.state = Delivery::Sent;
        } else {
            send.attempts += 1;
            send.state = Delivery::Waiting;
            send.retry_at = now + 2u64.saturating_pow(send.attempts).min(MAX_WAIT);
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
            self.stage = Stage::Words;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::report::tests::{finished, incident, still};

    fn waiting() -> Report {
        Report::of_incident(&incident(), 1200)
    }

    fn written(reporter: &mut Reporter, id: &str) {
        reporter.events(id, Ok(Vec::new()));
        assert_eq!(reporter.wants_words().unwrap().id, id);
        reporter.written(id, finished().written.unwrap());
    }

    fn none_off(_: Channel) -> bool {
        false
    }

    #[test]
    fn a_report_is_written_then_sent_once_over_each_channel() {
        let mut reporter = Reporter::default();
        reporter.add(waiting());
        assert!(reporter.start_send(1200, |_| false).is_none());
        written(&mut reporter, "1000-ab");
        assert!(
            reporter.start_send(1210, |id| id == "1000-ab").is_none(),
            "the incident's messages go first"
        );
        let (channel, _) = reporter.start_send(1210, |_| false).unwrap();
        assert_eq!(channel, Channel::Gotify);
        reporter.sent("1000-ab", channel, false, 1210);
        let (channel, _) = reporter.start_send(1211, |_| false).unwrap();
        assert_eq!(channel, Channel::Email, "one does not hold up the other");
        reporter.sent("1000-ab", channel, true, 1211);
        assert!(reporter.start_send(1211, |_| false).is_none());
        assert_eq!(
            reporter.start_send(1212, |_| false).unwrap().0,
            Channel::Gotify
        );

        let saved = reporter.take_changed();
        let mut reporter = Reporter::resume(saved);
        assert!(reporter.start_send(9999, |_| false).is_none());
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
        reporter.tick(1300, |channel| channel == Channel::Gotify);
        assert_eq!(
            reporter.start_send(1300, |_| false).unwrap().0,
            Channel::Email
        );
        reporter.sent("1000-ab", Channel::Email, false, 1300);
        reporter.tick(1210 + LIFE, none_off);
        assert!(reporter.start_send(1210 + LIFE, |_| false).is_none());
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
        reporter.events("1100-a", Err("Frigate is down.".into()));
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
        assert!(reporter.start_send(9999, |_| false).is_none());
    }
}
