//! The saved incidents as a browser lists and opens them. This runs in the
//! wall and only reads, except for answers, which the agent takes in.

use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::{Mutex, PoisonError},
    time::SystemTime,
};

use super::{
    Cite, Doing, IncidentAssessment, IncidentDetail, IncidentEvent, IncidentItem, IncidentPicture,
    IncidentReport, IncidentResponse, Recording, Statement, Verdict, brief,
    config::{Files, Given},
    incident::{Incident, Response},
    now, render,
    report::{Claim, Draft, Report, number},
    setup,
    store::{Store, valid_id},
};
use crate::mqtt::discovery::camera_label;

/// The longest clip, in seconds. Something parked in view for an hour is one
/// event.
const CLIP: u64 = 5 * 60;
/// How much a clip shows around its event, in seconds.
const AROUND: u64 = 5;
/// How long Frigate may take to save what it records, in seconds.
const SAVING: u64 = 60;

const GONE: &str = "That incident is no longer here.";

/// An incident, a report, or both: one on recent events has no incident, and
/// one that is open has no report.
struct Saved {
    id: String,
    incident: Option<Incident>,
    report: Option<Report>,
    /// Answers the agent has yet to take in.
    waiting: Vec<Response>,
    doing: Option<Doing>,
    /// The parts of the report written so far.
    draft: Option<Draft>,
}

fn store(files: &Files) -> Result<Store, String> {
    Store::open(files.incidents())
        .map_err(|err| format!("Could not open the saved incidents: {err}"))
}

fn load(files: &Files, store: &Store, id: &str, waiting: &[Given]) -> Result<Saved, String> {
    let incident = store.load(id).ok();
    let report = store.load_report(id).ok();
    if incident.is_none() && report.is_none() {
        // Asked for again while the agent replaces a file.
        return Err(if files.incidents().join(id).exists() && valid_id(id) {
            "That incident could not be read.".into()
        } else {
            GONE.into()
        });
    }
    Ok(Saved {
        id: id.into(),
        incident,
        report,
        waiting: waiting
            .iter()
            .filter(|given| given.incident == id)
            .map(|given| given.response.clone())
            .collect(),
        doing: None,
        draft: None,
    })
}

impl Saved {
    fn item(&self) -> IncidentItem {
        let (incident, report) = (self.incident.as_ref(), self.report.as_ref());
        let findings = report.and_then(Report::findings);
        let last = incident.and_then(|incident| incident.assessments.last());
        // A failed report does not take back what was seen live.
        let threat = match findings {
            Some(findings) => Some(findings.threat),
            None if report.is_some_and(|report| report.written.is_some()) => {
                incident.and_then(Incident::known_threat)
            }
            None => last.and_then(|last| last.result.threat),
        };
        let picture = report
            .filter(|_| findings.is_some())
            .and_then(Report::key_still)
            .or_else(|| last.and_then(|last| last.stills.last()))
            .or_else(|| incident.and_then(|incident| incident.stills.last()))
            .or_else(|| report.and_then(Report::key_still));
        let summary = findings.map(|findings| {
            let texts: Vec<_> = findings.summary.iter().map(|c| c.text.as_str()).collect();
            texts.join(" ")
        });
        IncidentItem {
            id: self.id.clone(),
            title: match (incident, report) {
                (Some(incident), _) => incident.subject(),
                (None, Some(report)) => brief::outside(&report.title),
                (None, None) => String::new(),
            },
            started: incident
                .map(|incident| incident.started)
                .or(report.map(|report| report.from))
                .unwrap_or_default(),
            ended: match incident {
                Some(incident) => incident.ended,
                None => report.map(|report| report.to),
            },
            recent: incident.is_none(),
            cameras: incident
                .map(|incident| incident.cameras.clone())
                .or(report.map(|report| report.cameras.clone()))
                .unwrap_or_default(),
            threat,
            picture: picture.map(|still| still.token.clone()),
            summary: summary
                .or_else(|| last.map(|last| last.result.seen.clone()))
                .unwrap_or_default(),
            response: self.responses().last().map(|last| last.response),
            doing: self.doing.clone(),
        }
    }

    fn responses(&self) -> Vec<IncidentResponse> {
        let saved = match (&self.incident, &self.report) {
            (Some(incident), _) => &incident.responses[..],
            (None, Some(report)) => &report.responses[..],
            (None, None) => &[],
        };
        let mut all: Vec<_> = saved
            .iter()
            .chain(&self.waiting)
            .map(|response| IncidentResponse {
                response: response.response,
                at: response.at,
            })
            .collect();
        // One left for the agent can be older than one saved since.
        all.sort_by_key(|response| response.at);
        all
    }

    /// The report's events in its own order, which its statements cite, then
    /// what the incident itself heard when the report has none from Frigate.
    fn events(&self) -> Vec<IncidentEvent> {
        let mut events: Vec<IncidentEvent> = match (&self.report, &self.incident) {
            (Some(report), _) => report
                .events
                .iter()
                .map(|event| IncidentEvent {
                    at: event.at,
                    until: event.until,
                    camera: event.camera.clone(),
                    what: event.what.clone(),
                })
                .collect(),
            (None, Some(incident)) => incident
                .requests
                .iter()
                .map(|asked| IncidentEvent {
                    at: asked.at,
                    until: None,
                    camera: String::new(),
                    what: format!("Request: {}", asked.reason),
                })
                .collect(),
            (None, None) => Vec::new(),
        };
        if events.iter().all(|event| event.camera.is_empty()) {
            events.extend(self.heard());
        }
        events
    }

    /// What Frigate said on the broker, oldest first.
    fn heard(&self) -> Vec<IncidentEvent> {
        let mut heard: Vec<_> = self
            .incident
            .iter()
            .flat_map(|incident| {
                incident.reviews.values().map(|review| {
                    let objects: Vec<_> = review.objects.iter().map(|o| camera_label(o)).collect();
                    IncidentEvent {
                        at: if review.started == 0 {
                            incident.started
                        } else {
                            review.started
                        },
                        until: review.ended.then_some(review.seen),
                        camera: review.camera.clone(),
                        what: if objects.is_empty() {
                            "Activity".into()
                        } else {
                            objects.join(", ")
                        },
                    }
                })
            })
            .collect();
        heard.sort_by_key(|event| event.at);
        heard
    }

    fn report_view(&self) -> Option<IncidentReport> {
        let report = self.report.as_ref()?;
        let statements = |claims: &[Claim]| -> Vec<Statement> {
            claims
                .iter()
                .map(|claim| Statement {
                    text: claim.text.clone(),
                    cites: claim
                        .cites
                        .iter()
                        .filter_map(|id| match number(id, 'P') {
                            Some(at) => Some(Cite::Picture(report.stills.get(at)?.token.clone())),
                            None => Some(Cite::Event(
                                number(id, 'E').filter(|at| *at < report.events.len())?,
                            )),
                        })
                        .collect(),
                })
                .collect()
        };
        let findings = report.findings();
        let draft = self
            .draft
            .as_ref()
            .filter(|_| report.written.is_none())
            .cloned()
            .unwrap_or_default();
        let part = |pick: fn(&super::report::Findings) -> &Vec<Claim>, begun: &[Claim]| {
            statements(findings.map_or(begun, |findings| pick(findings)))
        };
        let mut uncertainties = report.uncertainties();
        uncertainties.extend(draft.uncertainties);
        Some(IncidentReport {
            finished: report.written.is_some(),
            threat: findings.map(|findings| findings.threat),
            confidence: findings.map(|findings| findings.confidence),
            summary: part(|f| &f.summary, &draft.summary),
            observations: part(|f| &f.observations, &draft.observations),
            conclusions: part(|f| &f.conclusions, &draft.conclusions),
            uncertainties,
            why: report
                .written
                .as_ref()
                .map(|written| written.why.clone())
                .unwrap_or_default(),
            model: report
                .written
                .as_ref()
                .map(|written| written.model.clone())
                .unwrap_or_default(),
        })
    }

    fn detail(&self) -> IncidentDetail {
        let mut stills = match (&self.incident, &self.report) {
            (Some(incident), _) => incident.stills.clone(),
            (None, Some(report)) => report.stills.clone(),
            (None, None) => Vec::new(),
        };
        stills.sort_by_key(|still| still.shows);
        let assessments = match (&self.incident, &self.report) {
            (Some(incident), _) => incident
                .assessments
                .iter()
                .map(|assessed| IncidentAssessment {
                    result: assessed.result.clone(),
                    pictures: assessed.stills.iter().map(|s| s.token.clone()).collect(),
                })
                .collect(),
            (None, Some(report)) => report
                .assessments
                .iter()
                .map(|result| IncidentAssessment {
                    result: result.clone(),
                    pictures: Vec::new(),
                })
                .collect(),
            (None, None) => Vec::new(),
        };
        IncidentDetail {
            item: self.item(),
            pictures: stills
                .into_iter()
                .map(|still| IncidentPicture {
                    token: still.token,
                    camera: still.camera,
                    at: still.shows,
                })
                .collect(),
            events: self.events(),
            assessments,
            responses: self.responses(),
            report: self.report_view(),
        }
    }
}

/// When an incident's two files last changed, and their sizes.
type Stamp = [Option<(SystemTime, u64)>; 2];

/// The list as last read, so a browser that asks every few seconds costs
/// little.
static READ: Mutex<BTreeMap<PathBuf, (Stamp, IncidentItem)>> = Mutex::new(BTreeMap::new());

/// Every saved incident and report on recent events, newest first. Blocks.
pub fn list(files: &Files) -> Result<Vec<IncidentItem>, String> {
    if !files.incidents().exists() {
        return Ok(Vec::new());
    }
    let store = store(files)?;
    let ids = store
        .ids()
        .map_err(|err| format!("Could not read the saved incidents: {err}"))?;
    let (waiting, live, time) = (files.responses(), files.live_now(), now());
    let mut read = READ.lock().unwrap_or_else(PoisonError::into_inner);
    let before = std::mem::take(&mut *read);
    let mut items = Vec::new();
    for id in ids.into_iter().rev() {
        let folder = files.incidents().join(&id);
        let stamp = ["incident.json", "report.json"].map(|name| {
            let data = fs::metadata(folder.join(name)).ok()?;
            Some((data.modified().ok()?, data.len()))
        });
        let answered = waiting.iter().any(|given| given.incident == id);
        let mut item = match before.get(&folder) {
            Some((then, item)) if *then == stamp && !answered => item.clone(),
            _ => match load(files, &store, &id, &waiting) {
                Ok(saved) => saved.item(),
                Err(_) => continue,
            },
        };
        if !answered {
            read.insert(folder, (stamp, item.clone()));
        }
        // Kept apart from what was read, which is as the files are.
        item.doing = live.doing(&id, time);
        items.push(item);
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.started));
    Ok(items)
}

/// One incident in depth. Blocks.
pub fn open(files: &Files, id: &str) -> Result<IncidentDetail, String> {
    // Read first: a report finished meanwhile then has its findings, not
    // neither.
    let live = files.live_now();
    let mut saved = load(files, &store(files)?, id, &files.responses())?;
    saved.doing = live.doing(id, now());
    saved.draft = live.draft(id).cloned();
    Ok(saved.detail())
}

/// Keeps the owner's answer. The agent has the incidents in hand while it
/// runs, so it takes it in; otherwise it is saved here. Blocks.
pub fn respond(files: &Files, id: &str, response: Verdict) -> Result<IncidentDetail, String> {
    answer(files, id, response, setup::running().is_some())
}

fn answer(
    files: &Files,
    id: &str,
    response: Verdict,
    running: bool,
) -> Result<IncidentDetail, String> {
    let store = store(files)?;
    let saved = load(files, &store, id, &[])?;
    let response = Response {
        response,
        at: now(),
    };
    if running {
        files.leave_response(Given {
            incident: id.into(),
            response,
        })?;
    } else {
        let result = match (saved.incident, saved.report) {
            (Some(mut incident), _) => {
                response.keep(&mut incident.responses);
                store.save(&incident)
            }
            (None, Some(mut report)) => {
                response.keep(&mut report.responses);
                store.save_report(&report)
            }
            (None, None) => Ok(()),
        };
        result.map_err(|err| format!("Your answer could not be saved: {err}"))?;
    }
    open(files, id)
}

/// A saved picture. Blocks.
pub fn picture(files: &Files, id: &str, token: &str) -> Result<Vec<u8>, String> {
    let known = valid_id(id) && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit());
    known
        .then(|| fs::read(store(files).ok()?.still_path(id, token)).ok())
        .flatten()
        .ok_or_else(|| "That picture is no longer here.".into())
}

/// The report as an HTML file with its pictures, and the file's name. One
/// not begun yet has what is known so far. Blocks.
pub fn export(files: &Files, id: &str) -> Result<(String, String), String> {
    let store = store(files)?;
    let saved = load(files, &store, id, &files.responses())?;
    let mut report = match (saved.report, &saved.incident) {
        (Some(report), _) => report,
        (None, Some(incident)) => Report::of_incident(incident, now()),
        (None, None) => return Err(GONE.into()),
    };
    for response in saved.waiting {
        response.keep(&mut report.responses);
    }
    let html = render::html(&report, |token| fs::read(store.still_path(id, token)).ok());
    Ok((render::file_name(&report), html))
}

/// What Frigate recorded of the event that began on `camera` at `at`. Blocks.
pub fn recording(files: &Files, id: &str, camera: &str, at: u64) -> Result<Recording, String> {
    let saved = load(files, &store(files)?, id, &[])?;
    // One shown while the incident was open may not be among the report's.
    let event = saved
        .events()
        .into_iter()
        .chain(saved.heard())
        .find(|event| !camera.is_empty() && event.camera == camera && event.at == at)
        .ok_or("That event has no recording.")?;
    let ended = saved.item().ended.unwrap_or_else(now);
    let until = event.until.unwrap_or(ended).max(event.at) + AROUND;
    let from = event.at.saturating_sub(AROUND);
    Ok(Recording {
        camera: event.camera,
        from,
        to: until.min(from + CLIP),
        fresh: now() < at + SAVING,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        Assessment, Threat, What,
        frigate::{PastReview, ReviewEvent, Severity, Stage},
        incident::{Assessed, Engine},
        live::Live,
        report::tests::{finished, incident, still},
        store::TestDir,
    };

    /// An ended incident with its report and pictures.
    fn saved(dir: &TestDir) -> (Files, Store, Report) {
        let files = Files::at(&dir.0);
        assert!(list(&files).unwrap().is_empty());
        let store = Store::open(files.incidents()).unwrap();
        let mut incident = incident();
        for still in &mut incident.stills {
            still.token = store.save_still(&incident.id, b"picture").unwrap();
        }
        store.save(&incident).unwrap();
        let mut report = finished();
        report.stills = incident.stills.clone();
        store.begin_report(&report).unwrap();
        (files, store, report)
    }

    #[test]
    fn incidents_are_listed_newest_first_and_read_again_when_they_change() {
        let dir = TestDir::new();
        let (files, store, report) = saved(&dir);
        let mut later = incident();
        later.id = "2000-ab".into();
        later.started = 2000;
        later.ended = None;
        store.save(&later).unwrap();
        let listed = list(&files).unwrap();
        let ids: Vec<_> = listed.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["2000-ab", "1000-ab"]);
        assert_eq!(listed[0].threat, None);
        assert!(listed[0].ended.is_none());
        assert_eq!(listed[1].threat, Some(Threat::High));
        assert_eq!(listed[1].title, "Gate *beam*");
        assert_eq!(listed[1].summary, "Someone forced <the> gate.");
        assert_eq!(listed[1].response, Some(Verdict::Confirmed));
        let key = report.key_still().map(|still| still.token.clone());
        assert_eq!(listed[1].picture, key);

        later.assessments.push(Assessed {
            result: Assessment {
                threat: Some(Threat::Low),
                title: "cat on the wall".into(),
                ..Assessment::failed(2001, "A cat.".into(), "AI".into())
            },
            evidence: String::new(),
            stills: vec![still("yard", 2001)],
        });
        store.save(&later).unwrap();
        let again = list(&files).unwrap();
        assert_eq!(again[0].threat, Some(Threat::Low));
        assert_eq!(again[0].title, "Cat on the wall");
        assert_eq!(again[1], listed[1]);
    }

    #[test]
    fn statements_cite_the_pictures_and_events_shown() {
        let dir = TestDir::new();
        let (files, _, report) = saved(&dir);
        let shown = open(&files, &report.id).unwrap();
        assert_eq!(shown.pictures.len(), 2);
        let view = shown.report.unwrap();
        assert!(view.finished && view.uncertainties.contains(&"It is dark.".to_string()));
        assert_eq!(
            view.summary[0].cites,
            [
                Cite::Picture(shown.pictures[0].token.clone()),
                Cite::Event(0)
            ]
        );
        assert!(shown.events[0].what.starts_with("Request"));
        assert_eq!(shown.events[1].what, "Alert: Person");
        assert_eq!(
            recording(&files, &report.id, "yard", 1002).unwrap(),
            Recording {
                camera: "yard".into(),
                from: 997,
                to: 1027,
                fresh: false
            }
        );
        assert!(
            recording(&files, &report.id, "", shown.events[0].at).is_err(),
            "a request"
        );
        assert!(recording(&files, &report.id, "yard", 9).is_err());
        for bad in ["../x", "9999-ab", ""] {
            assert!(open(&files, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_open_incident_shows_what_frigate_said_so_far() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let store = Store::open(files.incidents()).unwrap();
        let mut engine = Engine::default();
        let at = now();
        let event = |stage| ReviewEvent {
            id: format!("{}.308396-fqk5ka", at - 600),
            camera: "yard".into(),
            severity: Severity::Alert,
            stage,
            objects: vec!["person".into()],
        };
        engine.review(event(Stage::New), at, || Store::new_id(at));
        engine.review(event(Stage::Update), at, || Store::new_id(at));
        let incident = engine.take_changed().remove(0);
        store.save(&incident).unwrap();
        let shown = open(&files, &incident.id).unwrap();
        assert!(shown.report.is_none() && shown.item.ended.is_none());
        assert_eq!(shown.item.title, "Person at the yard");
        assert_eq!(shown.events[0].what, "Person");
        assert_eq!(
            (shown.events[0].at, shown.events[0].until),
            (at - 600, None)
        );
        let clip = recording(&files, &incident.id, "yard", at - 600).unwrap();
        assert_eq!(clip.to - clip.from, CLIP, "a long one is cut");
        assert!(!clip.fresh);
        // It keeps its clip when the report puts other events in the list.
        let mut report = Report::of_incident(&incident, at);
        report.add_events(Ok(vec![PastReview {
            camera: "gate".into(),
            started: at - 10,
            ended: None,
            severity: Severity::Alert,
            objects: Vec::new(),
        }]));
        store.begin_report(&report).unwrap();
        let events = open(&files, &incident.id).unwrap().events;
        assert_eq!(events[0].camera, "gate");
        let same = recording(&files, &incident.id, "yard", at - 600).unwrap();
        assert_eq!((same.camera, same.from), (clip.camera, clip.from));
        assert!(
            recording(&files, &incident.id, "gate", at - 10)
                .unwrap()
                .fresh
        );
        std::fs::remove_file(files.incidents().join(&incident.id).join("report.json")).unwrap();
        let (_, html) = export(&files, &incident.id).unwrap();
        assert!(html.contains("still being written"));
    }

    #[test]
    fn a_report_being_written_shows_its_finished_parts() {
        let dir = TestDir::new();
        let (files, store, mut report) = saved(&dir);
        let done = report.written.take().unwrap();
        let findings = done.findings.clone().unwrap();
        store.save_report(&report).unwrap();
        let shown = open(&files, &report.id).unwrap();
        assert_eq!(shown.item.doing, None);
        assert!(shown.report.unwrap().observations.is_empty());

        let mut live = Live::begin(1000);
        let draft = Draft {
            observations: findings.observations,
            uncertainties: vec!["It is dark.".into()],
            ..Draft::default()
        };
        let doing = BTreeMap::from([(report.id.clone(), (What::Writing, 2))]);
        live.update(now(), true, doing, Some(&(report.id.clone(), draft)));
        files.save_live(&live).unwrap();
        let shown = open(&files, &report.id).unwrap();
        let doing = shown.item.doing.unwrap();
        assert_eq!((doing.what, doing.pictures), (What::Writing, 2));
        assert_eq!(list(&files).unwrap()[0].doing.as_ref(), Some(&doing));
        let view = shown.report.unwrap();
        assert!(!view.finished && view.threat.is_none() && view.summary.is_empty());
        assert_eq!(
            view.observations[0].cites,
            [Cite::Picture(shown.pictures[0].token.clone())]
        );
        assert!(view.uncertainties.contains(&"It is dark.".to_string()));

        // What is finished takes its place.
        report.written = Some(done);
        store.save_report(&report).unwrap();
        let view = open(&files, &report.id).unwrap().report.unwrap();
        assert!(view.finished && !view.summary.is_empty());
        let dark = view.uncertainties.iter().filter(|u| *u == "It is dark.");
        assert_eq!(dark.count(), 1);
    }

    #[test]
    fn an_answer_is_shown_at_once_and_left_to_a_running_agent() {
        let dir = TestDir::new();
        let (files, store, report) = saved(&dir);
        let shown = answer(&files, &report.id, Verdict::Dismissed, true).unwrap();
        assert_eq!(shown.item.response, Some(Verdict::Dismissed));
        assert_eq!(
            list(&files).unwrap()[0].response,
            Some(Verdict::Dismissed),
            "before the agent has it"
        );
        assert_eq!(store.load(&report.id).unwrap().responses.len(), 1);
        assert!(export(&files, &report.id).unwrap().1.contains("Dismissed."));
        let left = files.take_responses();
        assert_eq!(left[0].response.response, Verdict::Dismissed);
        assert!(files.take_responses().is_empty(), "taken once");

        answer(&files, &report.id, Verdict::Dismissed, false).unwrap();
        assert_eq!(store.load(&report.id).unwrap().responses.len(), 2);
        assert!(answer(&files, "9999-ab", Verdict::Confirmed, true).is_err());
    }

    #[test]
    fn an_answer_a_stopped_agent_left_stays_before_newer_ones() {
        let dir = TestDir::new();
        let (files, _, report) = saved(&dir);
        let given = |response, at| Given {
            incident: report.id.clone(),
            response: Response { response, at },
        };
        files
            .leave_response(given(Verdict::Dismissed, now() - 60))
            .unwrap();
        let shown = answer(&files, &report.id, Verdict::Confirmed, false).unwrap();
        assert_eq!(shown.item.response, Some(Verdict::Confirmed));
        assert_eq!(shown.responses.len(), 3);
        assert!(shown.responses.is_sorted_by_key(|response| response.at));
        let html = export(&files, &report.id).unwrap().1;
        assert!(html.find("Dismissed.") < html.rfind("Confirmed."));
    }

    #[test]
    fn only_saved_pictures_are_given_out() {
        let dir = TestDir::new();
        let (files, _, report) = saved(&dir);
        let token = &report.stills[0].token;
        assert_eq!(picture(&files, &report.id, token).unwrap(), b"picture");
        for (id, token) in [
            (report.id.as_str(), "../incident"),
            (&report.id, &"0".repeat(32)),
            ("..", token),
        ] {
            assert!(picture(&files, id, token).is_err());
        }
        let (name, html) = export(&files, &report.id).unwrap();
        assert!(name.ends_with(".html") && html.contains("base64,cGljdHVyZQ=="));
    }
}
