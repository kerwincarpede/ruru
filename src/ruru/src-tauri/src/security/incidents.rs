use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::{Mutex, PoisonError},
    time::SystemTime,
};

use super::{
    AiCut, Cite, DiagramStep, Doing, Footage, IncidentAlarm, IncidentAssessment, IncidentDetail,
    IncidentDiagram, IncidentEvent, IncidentItem, IncidentMoment, IncidentPicture, IncidentReport,
    IncidentResponse, Recording, StartedBy, StartedKind, Statement, Verdict, Video, brief,
    config::{AskedVideo, Files, Given},
    incident::{Incident, Response, Still},
    now, render,
    report::{Claim, Draft, Report, Written, number},
    setup,
    store::{Store, valid_id},
};
use crate::mqtt::discovery::camera_label;

const CLIP: u64 = 5 * 60;
const AROUND: u64 = 5;
const SAVING: u64 = 60;

const GONE: &str = "That incident is no longer here.";

struct Saved {
    id: String,
    incident: Option<Incident>,
    report: Option<Report>,
    waiting: Vec<Response>,
    doing: Option<Doing>,
    draft: Option<Draft>,
    footage: Option<Footage>,
    video: Option<Video>,
    edit: Option<AiCut>,
}

fn mode(state: &str) -> Option<&'static str> {
    Some(match state {
        "disarmed" => "off",
        "armed_home" => "home",
        "armed_away" => "away",
        "armed_night" => "night",
        "armed_vacation" => "vacation",
        "armed_custom_bypass" => "custom",
        _ => return None,
    })
}

fn started_by(incident: Option<&Incident>) -> StartedBy {
    let by = |kind| StartedBy {
        kind,
        camera: None,
        mode: None,
        sensors: Some(Vec::new()),
        what: None,
    };
    let Some(incident) = incident else {
        return by(StartedKind::Recent);
    };
    let kind = incident.opened_by.unwrap_or_else(|| {
        let first = incident.requests.first();
        match first.filter(|asked| asked.at <= incident.started) {
            Some(asked) if asked.minutes == 0 => StartedKind::Alarm,
            Some(_) => StartedKind::Request,
            None => StartedKind::Camera,
        }
    });
    match kind {
        StartedKind::Alarm => {
            let first = alarms(incident).into_iter().next();
            StartedBy {
                mode: first.as_ref().and_then(|alarm| alarm.mode),
                sensors: first.map_or(Some(Vec::new()), |alarm| alarm.sensors),
                ..by(kind)
            }
        }
        StartedKind::Camera => StartedBy {
            camera: incident.cameras.first().cloned(),
            what: incident
                .cameras
                .first()
                .and_then(|camera| first_seen(incident, camera)),
            ..by(kind)
        },
        StartedKind::Request => StartedBy {
            what: incident.requests.first().map(|asked| asked.reason.clone()),
            ..by(kind)
        },
        StartedKind::Recent => by(kind),
    }
}

fn first_seen(incident: &Incident, camera: &str) -> Option<String> {
    let reviews = incident.reviews.values();
    let first = reviews
        .filter(|review| review.camera == camera)
        .min_by_key(|review| review.started)?;
    let objects: Vec<_> = first.objects.iter().map(|o| camera_label(o)).collect();
    (!objects.is_empty()).then(|| objects.join(", "))
}

fn alarms(incident: &Incident) -> Vec<IncidentAlarm> {
    let first = incident.alarms.first().map(|alarm| alarm.at);
    let asked = incident.requests.iter();
    let unnamed = asked
        .filter(|asked| asked.minutes == 0 && first.is_none_or(|first| asked.at < first))
        .map(|asked| IncidentAlarm {
            at: asked.at,
            mode: None,
            sensors: Some(Vec::new()),
        });
    let alarms = incident.alarms.iter().map(|alarm| IncidentAlarm {
        at: alarm.at,
        mode: alarm.mode.as_deref().and_then(mode),
        sensors: Some(alarm.sensors.clone()),
    });
    unnamed.chain(alarms).collect()
}

fn store(files: &Files) -> Result<Store, String> {
    Store::open(files.incidents())
        .map_err(|err| format!("Could not open the saved incidents: {err}"))
}

fn load(files: &Files, store: &Store, id: &str, waiting: &[Given]) -> Result<Saved, String> {
    let incident = store.load(id).ok();
    let report = store.load_report(id).ok();
    if incident.is_none() && report.is_none() {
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
        footage: store.footage(id).ok(),
        video: None,
        edit: None,
    })
}

impl Saved {
    fn item(&self) -> IncidentItem {
        let (incident, report) = (self.incident.as_ref(), self.report.as_ref());
        let findings = report.and_then(Report::findings);
        let main = incident.and_then(|incident| match incident.ended {
            Some(_) => incident.main_answer(),
            None => incident.standing_answer(),
        });
        let threat = match findings {
            Some(findings) => Some(findings.threat),
            None => main.and_then(|main| main.result.threat),
        };
        let picture = report
            .filter(|_| findings.is_some())
            .and_then(Report::key_still)
            .or_else(|| main.and_then(|main| main.stills.iter().rfind(|still| !still.close)))
            .or_else(|| incident.and_then(|incident| incident.stills.last()))
            .or_else(|| report.and_then(Report::key_still));
        let summary = findings.map(|findings| {
            let texts: Vec<_> = findings.summary.iter().map(|c| c.text.as_str()).collect();
            texts.join(" ")
        });
        IncidentItem {
            id: self.id.clone(),
            title: match (incident, report) {
                (Some(_), Some(report)) if findings.is_some() => report.heading(),
                (Some(incident), _) => incident.subject(),
                (None, Some(report)) => brief::outside(&report.heading()),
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
                .or_else(|| main.map(|main| main.result.seen.clone()))
                .unwrap_or_default(),
            response: self.responses().last().map(|last| last.response),
            doing: self.doing.clone(),
            started_by: started_by(incident),
            alarms: incident.map(alarms).unwrap_or_default(),
            moments: self
                .stills()
                .into_iter()
                .map(|still| IncidentMoment {
                    camera: still.camera,
                    at: still.shows,
                })
                .collect(),
        }
    }

    fn stills(&self) -> Vec<Still> {
        let mut stills = match &self.incident {
            Some(incident) => incident.stills.clone(),
            None => Vec::new(),
        };
        for still in self.report.iter().flat_map(|report| &report.stills) {
            if !stills.iter().any(|other| other.token == still.token) {
                stills.push(still.clone());
            }
        }
        stills.sort_by_key(|still| still.shows);
        stills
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
                by: response.by.clone(),
            })
            .collect();
        all.sort_by_key(|response| response.at);
        all
    }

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
                    what: asked.what(),
                })
                .collect(),
            (None, None) => Vec::new(),
        };
        if events.iter().all(|event| event.camera.is_empty()) {
            events.extend(self.heard());
        }
        events
    }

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
        let cited = |cites: &[String]| -> Vec<Cite> {
            cites
                .iter()
                .filter_map(|id| match number(id, 'P') {
                    Some(at) => Some(Cite::Picture(report.stills.get(at)?.token.clone())),
                    None => Some(Cite::Event(
                        number(id, 'E').filter(|at| *at < report.events.len())?,
                    )),
                })
                .collect()
        };
        let statements = |claims: &[Claim]| -> Vec<Statement> {
            claims
                .iter()
                .map(|claim| Statement {
                    text: claim.text.clone(),
                    cites: cited(&claim.cites),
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
        let said = |pick: fn(&Written) -> &String| {
            let written = report.written.as_ref();
            written
                .map(|written| pick(written).clone())
                .unwrap_or_default()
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
            why: said(|written| &written.why),
            model: said(|written| &written.model),
            reviewer: said(|written| &written.reviewer),
            corrected: said(|written| &written.corrected),
            diagram: report
                .written
                .as_ref()
                .and_then(|written| written.diagram.as_ref())
                .map(|diagram| IncidentDiagram {
                    places: diagram.places.clone(),
                    actors: diagram.actors.clone(),
                    steps: diagram
                        .steps
                        .iter()
                        .map(|step| DiagramStep {
                            at: step.at,
                            actor: step.actor,
                            place: step.place,
                            text: step.text.clone(),
                            seen: step.seen,
                            cites: cited(&step.cites),
                        })
                        .collect(),
                }),
        })
    }

    fn detail(&self) -> IncidentDetail {
        let assessments = match (&self.incident, &self.report) {
            (Some(incident), _) => incident
                .assessments
                .iter()
                .map(|assessed| IncidentAssessment {
                    result: assessed.result.clone(),
                    pictures: assessed
                        .stills
                        .iter()
                        .filter(|still| !still.close)
                        .map(|still| still.token.clone())
                        .collect(),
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
            pictures: self
                .stills()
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
            footage: self.footage.clone(),
            video: self.video,
            edit: self.edit.clone(),
        }
    }
}

type Stamp = [Option<(SystemTime, u64)>; 2];

static READ: Mutex<BTreeMap<PathBuf, (Stamp, IncidentItem)>> = Mutex::new(BTreeMap::new());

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
        item.doing = live.doing(&id, time);
        items.push(item);
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.started));
    Ok(items)
}

pub fn open(files: &Files, id: &str) -> Result<IncidentDetail, String> {
    let live = files.live_now();
    let store = store(files)?;
    let mut saved = load(files, &store, id, &files.responses())?;
    saved.edit = store.edit(id).ok();
    saved.doing = live.doing(id, now());
    saved.draft = live.draft(id).cloned();
    let videos = files.videos();
    let asked = |asked: &AskedVideo| asked.incident == id && asked.is_fresh(now());
    saved.video = if videos.iter().any(asked) {
        Some(Video::Making)
    } else {
        live.video(id, now())
    };
    Ok(saved.detail())
}

const LINK_LIFE: u64 = 24 * 60 * 60;

pub fn link_ends(files: &Files, id: &str) -> Option<u64> {
    let saved = load(files, &store(files).ok()?, id, &[]).ok()?;
    let ended = match (&saved.incident, &saved.report) {
        (Some(incident), _) => incident.ended,
        (None, report) => Some(report.as_ref()?.created),
    };
    Some(ended.map_or(u64::MAX, |ended| ended.saturating_add(LINK_LIFE)))
}

pub fn respond(
    files: &Files,
    id: &str,
    response: Verdict,
    by: Option<String>,
) -> Result<IncidentDetail, String> {
    answer(files, id, response, by, setup::running().is_some())
}

fn answer(
    files: &Files,
    id: &str,
    response: Verdict,
    by: Option<String>,
    running: bool,
) -> Result<IncidentDetail, String> {
    let store = store(files)?;
    let saved = load(files, &store, id, &[])?;
    let response = Response {
        response,
        at: now(),
        by,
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

pub fn make_video(files: &Files, id: &str) -> Result<IncidentDetail, String> {
    ask_video(files, id, setup::running().is_some())
}

fn ask_video(files: &Files, id: &str, running: bool) -> Result<IncidentDetail, String> {
    let saved = load(files, &store(files)?, id, &[])?;
    let Some(incident) = &saved.incident else {
        return Err("There is no video of a report you asked for.".into());
    };
    if incident.ended.is_none() {
        return Err("That incident is still going on. Its video is made as it happens.".into());
    }
    let config = files.config()?;
    if !running || !config.enabled {
        return Err("Turn on the security agent first. It makes the video.".into());
    }
    if config.frigate_url.is_none() {
        return Err("There is no Frigate address.".into());
    }
    let shown = open(files, id)?;
    if shown.video == Some(Video::Making) {
        return Ok(shown);
    }
    files.ask_video(AskedVideo {
        incident: id.into(),
        at: now(),
    })?;
    open(files, id)
}

pub fn picture(files: &Files, id: &str, token: &str) -> Result<Vec<u8>, String> {
    let known = valid_id(id) && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit());
    known
        .then(|| fs::read(store(files).ok()?.still_path(id, token)).ok())
        .flatten()
        .ok_or_else(|| "That picture is no longer here.".into())
}

pub fn footage(files: &Files, id: &str, number: u32) -> Result<PathBuf, String> {
    let path = store(files)?.footage_path(id, number);
    (valid_id(id) && path.is_file())
        .then_some(path)
        .ok_or_else(|| "That footage is no longer here.".into())
}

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

pub fn recording(files: &Files, id: &str, camera: &str, at: u64) -> Result<Recording, String> {
    let saved = load(files, &store(files)?, id, &[])?;
    let pieces = saved.footage.iter().flat_map(|footage| &footage.pieces);
    let mut pieces = pieces.filter(|piece| piece.camera == camera);
    if let Some(piece) = pieces.find(|piece| piece.from / 1000 == at) {
        return Ok(Recording {
            camera: camera.into(),
            from: at,
            to: piece.to.div_ceil(1000),
            fresh: false,
        });
    }
    let event = saved
        .events()
        .into_iter()
        .chain(saved.heard())
        .find(|event| !camera.is_empty() && event.camera == camera && event.at == at)
        .ok_or("That event has no recording.")?;
    let ended = saved.item().ended.unwrap_or_else(now);
    let until = event.until.unwrap_or(ended).max(event.at) + AROUND;
    let from = event.at.saturating_sub(AROUND);
    let to = until.min(from + CLIP);
    Ok(Recording {
        camera: event.camera,
        from,
        to,
        fresh: now() < to + SAVING,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        Assessment, Threat, What,
        frigate::{PastReview, ReviewEvent, Severity, Stage},
        incident::{About, Assessed, Engine, tests::went_off},
        live::Live,
        report::tests::{finished, incident, still},
        store::TestDir,
    };

    #[test]
    fn an_incident_says_what_started_it() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let store = Store::open(files.incidents()).unwrap();
        let review = || ReviewEvent {
            id: "1.a".into(),
            camera: "gate".into(),
            severity: Severity::Alert,
            stage: Stage::New,
            objects: vec!["person".into()],
            detections: Vec::new(),
        };
        let keep = |started: u64, fill: &dyn Fn(&mut Engine)| {
            let mut engine = Engine::default();
            fill(&mut engine);
            let mut incident = engine.take_changed().remove(0);
            incident.id = format!("{started}-ab");
            incident.started = started;
            store.save(&incident).unwrap();
        };
        let yard = ["yard".to_string()];
        let id = || "a".to_string();
        keep(6000, &|engine| {
            engine.alarm(&yard, went_off(6000, &["Main gate beam"]), id);
            let mut later = went_off(6010, &["Main gate beam", "Shed"]);
            later.mode = Some("armed_home".into());
            engine.alarm(&yard, later, id);
        });
        keep(5000, &|engine| {
            engine.review(review(), 5000, id);
            engine.alarm(&yard, went_off(5010, &["Main gate beam"]), id);
        });
        keep(4000, &|engine| engine.alarm(&yard, went_off(4000, &[]), id));
        keep(3000, &|engine| engine.review(review(), 3000, id));
        keep(2000, &|engine| {
            engine.request(&yard, &crate::security::testing::request("Beam"), 2000, id);
            engine.review(review(), 2000, id);
        });
        let mut old = store.load("4000-ab").unwrap();
        old.id = "1500-ab".into();
        old.started = 1500;
        old.alarms.clear();
        old.opened_by = None;
        old.requests[0].at = 1500;
        store.save(&old).unwrap();
        let mut old = store.load("5000-ab").unwrap();
        old.id = "1200-ab".into();
        old.started = 1200;
        old.opened_by = None;
        store.save(&old).unwrap();
        let mut old = store.load("1500-ab").unwrap();
        old.id = "1100-ab".into();
        old.started = 1100;
        old.requests[0].at = 1100;
        old.alarms = vec![went_off(1160, &["Shed"])];
        store.save(&old).unwrap();
        let mut recent = finished();
        recent.id = "1000-ab".into();
        recent.from = 1000;
        store.begin_report(&recent).unwrap();

        let listed = serde_json::to_value(list(&files).unwrap()).unwrap();
        let said: Vec<_> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|item| &item["startedBy"])
            .collect();
        let by = |kind: &str, camera: Option<&str>, mode: Option<&str>, sensors| serde_json::json!({ "kind": kind, "camera": camera, "mode": mode, "sensors": sensors, "what": null });
        let with = |what: &str, mut by: serde_json::Value| {
            by["what"] = what.into();
            by
        };
        let at = |name: &str, at: u64| serde_json::json!({ "name": name, "at": at });
        let none = Vec::new;
        let wanted = [
            by(
                "alarm",
                None,
                Some("away"),
                vec![at("Main gate beam", 6000)],
            ),
            with("Person", by("camera", Some("gate"), None, none())),
            by("alarm", None, Some("away"), none()),
            with("Person", by("camera", Some("gate"), None, none())),
            with("Beam", by("request", None, None, none())),
            by("alarm", None, None, none()),
            with("Person", by("camera", Some("gate"), None, none())),
            by("alarm", None, None, none()),
            by("recent", None, None, none()),
        ];
        assert_eq!(said, wanted.iter().collect::<Vec<_>>());
        let shown = serde_json::to_value(open(&files, "6000-ab").unwrap()).unwrap();
        assert_eq!(shown["startedBy"], wanted[0]);
        let went_off = |at: u64, mode: Option<&str>, sensors| serde_json::json!({ "at": at, "mode": mode, "sensors": sensors });
        let both = vec![at("Main gate beam", 6010), at("Shed", 6010)];
        let joined = went_off(5010, Some("away"), vec![at("Main gate beam", 5010)]);
        let alarms = serde_json::json!([
            [
                went_off(6000, Some("away"), vec![at("Main gate beam", 6000)]),
                went_off(6010, Some("home"), both)
            ],
            [joined.clone()],
            [went_off(4000, Some("away"), none())],
            [],
            [],
            [went_off(1500, None, none())],
            [joined],
            [
                went_off(1100, None, none()),
                went_off(1160, Some("away"), vec![at("Shed", 1160)])
            ],
            [],
        ]);
        let sent: Vec<_> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|item| &item["alarms"])
            .collect();
        assert_eq!(serde_json::json!(sent), alarms);
        assert_eq!(shown["alarms"], alarms[0]);
    }

    #[test]
    fn a_video_is_asked_for_once_an_incident_is_over_and_the_agent_runs() {
        let dir = TestDir::new();
        let (files, store, report) = saved(&dir);
        let id = &report.id;
        let mut config = files.config().unwrap();
        config.enabled = true;
        let refused = |running| ask_video(&files, id, running).unwrap_err();
        assert!(refused(false).starts_with("Turn on the security agent"));
        files.save_config(&config).unwrap();
        assert!(refused(false).starts_with("Turn on the security agent"));
        assert_eq!(refused(true), "There is no Frigate address.");
        config.frigate_url = Some("http://frigate".into());
        files.save_config(&config).unwrap();
        let ended = store.load(id).unwrap();
        let mut going = ended.clone();
        going.ended = None;
        store.save(&going).unwrap();
        assert!(refused(true).starts_with("That incident is still going on."));
        store.save(&ended).unwrap();
        assert_eq!(open(&files, id).unwrap().video, None);

        for _ in 0..2 {
            let shown = ask_video(&files, id, true).unwrap();
            assert_eq!(shown.video, Some(Video::Making));
        }
        let asked = files.take_videos();
        assert_eq!(asked.len(), 1, "asked once");
        assert!(asked[0].incident == *id && asked[0].is_fresh(now()));
        assert!(files.take_videos().is_empty());
        assert_eq!(open(&files, id).unwrap().video, None);
        let left = AskedVideo {
            at: now() - 100,
            ..asked[0].clone()
        };
        files.ask_video(left).unwrap();
        assert_eq!(open(&files, id).unwrap().video, None, "nobody took it");
        files.take_videos();

        store.list_footage(id, &Footage::default()).unwrap();
        let again = ask_video(&files, id, true).unwrap();
        assert!(again.footage.is_some() && again.video == Some(Video::Making));
        assert_eq!(files.take_videos().len(), 1, "one can be made again");
        let mut recent = finished();
        recent.id = "900-ab".into();
        store.begin_report(&recent).unwrap();
        assert!(ask_video(&files, "900-ab", true).is_err());
        assert_eq!(ask_video(&files, "1-ab", true).unwrap_err(), GONE);
    }

    #[test]
    fn every_armed_mode_has_a_plain_name() {
        let names = [
            "disarmed",
            "armed_home",
            "armed_away",
            "armed_night",
            "armed_vacation",
            "armed_custom_bypass",
            "<b>",
        ]
        .map(mode);
        let plain = ["off", "home", "away", "night", "vacation", "custom"];
        assert_eq!(names[..6], plain.map(Some));
        assert_eq!(names[6], None);
    }

    #[test]
    fn the_list_has_the_time_of_every_picture() {
        let dir = TestDir::new();
        let (files, store, mut report) = saved(&dir);
        report.stills.push(still("gate", 1050));
        store.save_report(&report).unwrap();
        let times = |moments: &[IncidentMoment]| {
            let times = moments.iter().map(|m| (m.camera.clone(), m.at));
            times.collect::<Vec<_>>()
        };
        let listed = list(&files).unwrap().remove(0);
        let wanted = [("yard", 1001), ("gate", 1050), ("yard", 1060)];
        assert_eq!(
            times(&listed.moments),
            wanted.map(|(camera, at)| (camera.to_string(), at))
        );
        let shown = open(&files, &report.id).unwrap();
        let pictures: Vec<_> = shown.pictures.iter().map(|p| p.at).collect();
        assert_eq!(pictures, [1001, 1050, 1060]);
        assert_eq!(shown.item.moments, listed.moments);
    }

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
        assert_eq!(listed[1].title, "Someone forced the *gate*");
        assert_eq!(listed[1].summary, "Someone forced <the> gate.");
        assert_eq!(listed[1].response, Some(Verdict::Confirmed));
        let key = report.key_still().map(|still| still.token.clone());
        assert_eq!(listed[1].picture, key);

        later.assessments.push(Assessed {
            about: None,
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
    fn a_list_without_a_report_shows_the_most_serious_confirmed_threat() {
        let dir = TestDir::new();
        let (files, store, _) = saved(&dir);
        let mut later = incident();
        later.id = "2000-ab".into();
        let answer = |person: &str, threat, title: &str, camera: &str, at| Assessed {
            about: Some(About {
                cameras: vec![camera.into()],
                requests: 0,
            }),
            result: Assessment {
                threat: Some(threat),
                title: title.into(),
                sighting: serde_json::from_value(serde_json::json!({
                    "person": person, "person_where": "on_property",
                    "vehicle": "no", "vehicle_where": "nowhere", "vehicle_moving": "no",
                }))
                .unwrap(),
                ..Assessment::failed(at, String::new(), "AI".into())
            },
            evidence: String::new(),
            stills: vec![still(camera, at)],
        };
        later.assessments = vec![
            answer("yes", Threat::High, "man forces the door", "yard", 2001),
            answer("no", Threat::None, "empty porch", "yard", 2060),
        ];
        for (ended, threat, title, shows) in [
            (None, Threat::None, "Empty porch", 2060),
            (Some(2200), Threat::High, "Man forces the door", 2001),
        ] {
            later.ended = ended;
            store.save(&later).unwrap();
            let listed = list(&files).unwrap();
            let item = listed.iter().find(|item| item.id == later.id).unwrap();
            assert_eq!(item.threat, Some(threat));
            assert_eq!(item.title, title);
            assert_eq!(item.picture, Some(still("yard", shows).token));
        }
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
            detections: Vec::new(),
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
        report.add_events(Ok(vec![PastReview {
            camera: "street".into(),
            started: at - 200,
            ended: Some(at - 20),
            severity: Severity::Alert,
            objects: Vec::new(),
        }]));
        store.begin_report(&report).unwrap();
        let just_over = recording(&files, &incident.id, "street", at - 200).unwrap();
        assert!(just_over.fresh, "its end may not be saved yet");
        assert!(footage(&files, &incident.id, 1).is_err());
        let made = Footage {
            number: 1,
            pieces: vec![crate::security::FootagePiece {
                camera: "gate".into(),
                from: (at - 40) * 1000 + 300,
                to: (at - 20) * 1000 + 300,
                at: 0,
                tracked: None,
            }],
            ..Footage::default()
        };
        store
            .save_footage(&incident.id, &made, |_, _| Ok(()))
            .unwrap();
        assert_eq!(open(&files, &incident.id).unwrap().footage, Some(made));
        assert!(footage(&files, &incident.id, 1).unwrap().is_file());
        assert!(footage(&files, &incident.id, 2).is_err());
        let original = recording(&files, &incident.id, "gate", at - 40).unwrap();
        assert_eq!((original.from, original.to), (at - 40, at - 19));
        assert!(recording(&files, &incident.id, "yard", at - 40).is_err());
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
        live.update(now(), true, doing, Some(&(report.id.clone(), draft)), None);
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

        report.written = Some(done);
        store.save_report(&report).unwrap();
        let view = open(&files, &report.id).unwrap().report.unwrap();
        assert!(view.finished && !view.summary.is_empty());
        let dark = view.uncertainties.iter().filter(|u| *u == "It is dark.");
        assert_eq!(dark.count(), 1);
    }

    #[test]
    fn an_alert_link_ends_a_day_after_its_incident() {
        let dir = TestDir::new();
        let (files, store, mut report) = saved(&dir);
        let mut open = incident();
        open.id = "2000-ab".into();
        open.ended = None;
        store.save(&open).unwrap();
        report.created = 1500;
        store.save_report(&report).unwrap();
        assert_eq!(link_ends(&files, "2000-ab"), Some(u64::MAX), "still open");
        assert_eq!(link_ends(&files, "1000-ab"), Some(1200 + 86_400));

        report.id = "3000-ab".into();
        report.created = 3300;
        store.begin_report(&report).unwrap();
        assert_eq!(
            link_ends(&files, "3000-ab"),
            Some(3300 + 86_400),
            "a report without an incident"
        );

        store.delete("1000-ab").unwrap();
        for gone in ["1000-ab", "9999-ab", "../x", ""] {
            assert_eq!(link_ends(&files, gone), None, "{gone}");
        }
    }

    #[test]
    fn an_answer_is_shown_at_once_and_left_to_a_running_agent() {
        let dir = TestDir::new();
        let (files, store, report) = saved(&dir);
        let shown = answer(
            &files,
            &report.id,
            Verdict::Dismissed,
            Some("Kim".into()),
            true,
        )
        .unwrap();
        assert_eq!(shown.item.response, Some(Verdict::Dismissed));
        assert_eq!(
            list(&files).unwrap()[0].response,
            Some(Verdict::Dismissed),
            "before the agent has it"
        );
        assert_eq!(store.load(&report.id).unwrap().responses.len(), 1);
        assert!(export(&files, &report.id).unwrap().1.contains("All fine."));
        let left = files.take_responses();
        assert_eq!(left[0].response.response, Verdict::Dismissed);
        assert!(files.take_responses().is_empty(), "taken once");

        answer(&files, &report.id, Verdict::Dismissed, None, false).unwrap();
        assert_eq!(store.load(&report.id).unwrap().responses.len(), 2);
        assert!(answer(&files, "9999-ab", Verdict::Confirmed, None, true).is_err());
    }

    #[test]
    fn an_answer_a_stopped_agent_left_stays_before_newer_ones() {
        let dir = TestDir::new();
        let (files, _, report) = saved(&dir);
        let given = |response, at| Given {
            incident: report.id.clone(),
            response: Response {
                response,
                at,
                by: Some("Sam".into()),
            },
        };
        files
            .leave_response(given(Verdict::Dismissed, now() - 60))
            .unwrap();
        let shown = answer(&files, &report.id, Verdict::Confirmed, None, false).unwrap();
        assert_eq!(shown.item.response, Some(Verdict::Confirmed));
        assert_eq!(shown.responses.len(), 3);
        assert!(shown.responses.is_sorted_by_key(|response| response.at));
        let html = export(&files, &report.id).unwrap().1;
        assert!(html.find("All fine.") < html.rfind("Real concern."));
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

    #[test]
    fn a_reviewed_report_shows_its_title_diagram_and_own_pictures() {
        let dir = TestDir::new();
        let (files, store, mut report) = saved(&dir);
        report.stills.push(still("yard", 1050));
        let written = report.written.as_mut().unwrap();
        written.title = "Person forced the gate".into();
        written.reviewer = "Claude Code (claude-opus-5-6)".into();
        written.corrected = "Named the gate.".into();
        written.diagram = Some(crate::security::diagram::tests::diagram());
        store.save_report(&report).unwrap();
        let shown = open(&files, &report.id).unwrap();
        assert_eq!(shown.item.title, "Person forced the gate");
        let times: Vec<_> = shown.pictures.iter().map(|picture| picture.at).collect();
        assert_eq!(times, [1001, 1050, 1060]);
        let view = serde_json::to_value(shown.report.unwrap()).unwrap();
        assert_eq!(view["corrected"], "Named the gate.");
        assert_eq!(view["diagram"]["places"][0]["kind"], "outside");
        let step = &view["diagram"]["steps"][0];
        assert_eq!(step["cites"][0]["picture"], report.stills[0].token);
        assert_eq!((&step["actor"], &step["place"]), (&0.into(), &0.into()));
    }
}
