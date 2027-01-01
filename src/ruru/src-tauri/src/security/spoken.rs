use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    Confidence, Threat,
    brief::{list, on},
    incident::{Asked, Assessed, Incident},
};

pub const FRESH: u64 = 120;
const NAMED: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spoken {
    threat: Threat,
    confirmed: bool,
    asked: usize,
    #[serde(default)]
    told: BTreeSet<usize>,
}

impl Spoken {
    fn has_told(&self, request: usize) -> bool {
        request < self.asked || self.told.contains(&request)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Announcement {
    pub at: u64,
    pub message: String,
    pub attributes: Value,
}

impl Announcement {
    pub fn payload(&self) -> String {
        let mut payload = self.attributes.clone();
        payload["event_type"] = json!("announcement");
        payload["message"] = json!(self.message);
        payload.to_string()
    }

    pub fn is_fresh(&self, now: u64) -> bool {
        now < self.at + FRESH
    }
}

fn went_off(incident: &Incident, asked: &Asked) -> String {
    if asked.minutes > 0 {
        return format!("{}.", asked.reason.trim_end_matches('.'));
    }
    let alarm = incident.alarms.iter().rfind(|alarm| alarm.at == asked.at);
    let mut names: Vec<String> = alarm
        .into_iter()
        .flat_map(|alarm| &alarm.sensors)
        .map(|sensor| sensor.name.clone())
        .collect();
    if names.is_empty() {
        return "The alarm went off.".into();
    }
    if names.len() > NAMED {
        let more = names.split_off(NAMED).len();
        names.push(format!("{more} more"));
    }
    format!("{} set off the alarm.", list(&names))
}

fn looked_at(incident: &Incident, new: &Assessed) -> Vec<usize> {
    let covers = |index: usize, asked: &Asked| {
        new.about.as_ref().is_none_or(|about| {
            index < about.requests && asked.cameras.iter().any(|c| about.cameras.contains(c))
        })
    };
    let requests = incident.requests.iter().enumerate();
    requests
        .filter(|(index, asked)| covers(*index, asked))
        .map(|(index, _)| index)
        .collect()
}

fn causes(incident: &Incident, requests: &[usize]) -> String {
    let mut asked: Vec<&Asked> = requests.iter().map(|i| &incident.requests[*i]).collect();
    asked.sort_by_key(|asked| asked.minutes > 0);
    let mut causes: Vec<String> = Vec::new();
    for asked in asked {
        let cause = went_off(incident, asked);
        if !causes.contains(&cause) {
            causes.push(cause);
        }
    }
    if causes.len() > NAMED {
        let more = causes.split_off(NAMED).len();
        causes.push(format!("{more} more."));
    }
    causes.join(" ")
}

fn what(new: &Assessed) -> Option<String> {
    let result = &new.result;
    if result.title.is_empty() {
        return result.sighting.map(|sighting| sighting.words().into());
    }
    let end = if result.title.ends_with(['!', '?', '…']) {
        ""
    } else {
        "."
    };
    Some(format!("{}{end}", result.title))
}

pub fn announce(
    incident: &Incident,
    new: &Assessed,
    now: u64,
) -> Option<(Spoken, Option<Announcement>)> {
    let result = &new.result;
    let threat = result.threat?;
    let confirmed = result.confirmed();
    let before = incident.spoken.as_ref();
    let mut untold = looked_at(incident, new);
    untold.retain(|request| before.is_none_or(|before| !before.has_told(*request)));
    if !confirmed && threat == Threat::None && untold.is_empty() {
        return None;
    }
    let more = before.is_none_or(|before| {
        threat > before.threat || (confirmed && !before.confirmed) || !untold.is_empty()
    });
    let mut told = before.map_or_else(BTreeSet::new, |before| before.told.clone());
    told.extend(&untold);
    let spoken = Spoken {
        threat: before.map_or(threat, |before| before.threat.max(threat)),
        confirmed: confirmed || before.is_some_and(|before| before.confirmed),
        asked: before.map_or(0, |before| before.asked),
        told,
    };
    if !more {
        return Some((spoken, None));
    }
    let lead = match before {
        _ if !untold.is_empty() => causes(incident, &untold),
        None => format!("Seen on {}.", on(new.place(incident))),
        Some(_) => format!("Update from {}.", on(new.place(incident))),
    };
    let sure = match result.confidence {
        Some(Confidence::Low) => ", not very sure",
        _ => "",
    };
    let mut message = format!("{lead} {}{sure}.", result.level());
    if let Some(what) = what(new) {
        message = format!("{message} {what}");
    }
    let announcement = Announcement {
        at: now,
        message,
        attributes: json!({
            "incident": incident.id,
            "at": now,
            "threat": threat.name(),
            "confidence": result.confidence.map(Confidence::name),
            "confirmed": confirmed,
            "alarm": !incident.alarms.is_empty(),
            "cameras": incident.cameras,
        }),
    };
    Some((spoken, Some(announcement)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        Assessment, Place, Seen, Sighting,
        incident::{About, Alarm, Engine, tests::went_off as alarm},
        testing::request,
    };

    fn answer(person: Seen, threat: Threat) -> Assessed {
        let sighting = Sighting {
            person,
            person_where: Place::OnProperty,
            vehicle: Seen::No,
            vehicle_where: Place::Nowhere,
            vehicle_moving: Seen::No,
        };
        let words = match person {
            Seen::Yes => "Confirmed: a person on the property.",
            Seen::Unclear => "Not confirmed: it is unclear whether a person or vehicle is there.",
            Seen::No => {
                "Not confirmed: no person or moving vehicle on the property or close up at the gate."
            }
        };
        Assessed {
            about: None,
            result: Assessment {
                threat: Some(threat),
                confidence: Some(Confidence::Medium),
                title: "Adult walks to the closed gate".into(),
                seen: "At 09:28:48 an adult walks to the closed gate.".into(),
                sighting: Some(sighting),
                ..Assessment::failed(0, format!("{words} Why they came is unknown."), "AI".into())
            },
            evidence: String::new(),
            stills: Vec::new(),
        }
    }

    fn looked(new: Assessed, cameras: &[&str], requests: usize) -> Assessed {
        let about = About {
            cameras: cameras.iter().map(|camera| (*camera).into()).collect(),
            requests,
        };
        Assessed {
            about: Some(about),
            ..new
        }
    }

    struct House(Engine);

    impl House {
        fn alarm(alarm: Alarm) -> Self {
            let mut engine = Engine::default();
            engine.alarm(&["main_gate".into()], alarm, || "a".into());
            Self(engine)
        }

        fn camera() -> Self {
            let mut house = Self::alarm(alarm(900, &[]));
            let incident = house.0.get_mut("a").unwrap();
            incident.requests.clear();
            incident.alarms.clear();
            house
        }

        fn asked(&mut self, camera: &str, reason: &str, now: u64) {
            let cameras = [camera.to_string()];
            self.0
                .request(&cameras, &request(reason), now, || "a".into());
        }

        fn says(&mut self, new: Assessed, now: u64) -> Option<String> {
            self.0.assessed("a", new, now);
            let mut all = std::mem::take(&mut self.0.announcements);
            assert!(all.len() < 2);
            all.pop().map(|announcement| announcement.message)
        }
    }

    #[test]
    fn an_alarm_names_its_sensor_the_threat_and_what_happened() {
        let mut house = House::alarm(alarm(1000, &["Main gate beam"]));
        assert_eq!(
            house.says(answer(Seen::Yes, Threat::None), 1008),
            Some(
                "Main gate beam set off the alarm. No threat. Adult walks to the closed gate."
                    .into()
            )
        );
        let mut house = House::alarm(alarm(1000, &["A", "B", "C", "D", "E"]));
        let said = house.says(answer(Seen::No, Threat::None), 1008).unwrap();
        assert!(said.starts_with("A, B, C and 2 more set off the alarm. "));
        let mut house = House::alarm(alarm(1000, &[]));
        let said = house.says(answer(Seen::No, Threat::None), 1008).unwrap();
        assert!(said.starts_with("The alarm went off. "));
    }

    #[test]
    fn a_false_alarm_of_a_camera_is_not_read_out() {
        let mut house = House::camera();
        assert_eq!(house.says(answer(Seen::No, Threat::None), 1000), None);
        assert_eq!(house.says(answer(Seen::Unclear, Threat::None), 1010), None);
        let said = house.says(answer(Seen::Yes, Threat::None), 1020).unwrap();
        assert!(said.starts_with("Seen on Main gate. No threat"));
        let mut house = House::camera();
        assert!(
            house
                .says(answer(Seen::Unclear, Threat::Low), 1000)
                .is_some()
        );
    }

    #[test]
    fn an_incident_is_read_out_again_only_for_something_more() {
        let mut house = House::camera();
        assert!(house.says(answer(Seen::Yes, Threat::Low), 1000).is_some());
        for threat in [Threat::Low, Threat::None, Threat::Low] {
            assert_eq!(house.says(answer(Seen::Yes, threat), 1060), None);
        }
        let said = house.says(answer(Seen::Yes, Threat::High), 1120).unwrap();
        assert!(said.starts_with("Update from Main gate. High threat."));
        assert_eq!(house.says(answer(Seen::Yes, Threat::High), 1180), None);

        let beam = alarm(1190, &["Pool beam"]);
        house.0.alarm(&["pool".into()], beam, || "b".into());
        let said = house.says(answer(Seen::Yes, Threat::None), 1200).unwrap();
        assert!(said.starts_with("Pool beam set off the alarm"));
    }

    #[test]
    fn someone_found_after_an_empty_alarm_is_read_out() {
        let mut house = House::alarm(alarm(1000, &["Beam"]));
        assert!(house.says(answer(Seen::No, Threat::None), 1008).is_some());
        assert_eq!(house.says(answer(Seen::No, Threat::None), 1068), None);
        let said = house.says(answer(Seen::Yes, Threat::None), 1128).unwrap();
        assert!(said.starts_with("Update from Main gate. No threat"));
    }

    #[test]
    fn a_request_is_read_out_with_its_reason() {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request("Doorbell."), 1000, || "a".into());
        let said = House(engine).says(answer(Seen::No, Threat::None), 1008);
        assert!(said.unwrap().starts_with("Doorbell. No threat"));
    }

    #[test]
    fn an_answer_is_read_out_with_the_requests_it_was_about() {
        let nobody = |requests| looked(answer(Seen::No, Threat::None), &["gate"], requests);
        let mut house = House(Engine::default());
        house.asked("gate", "Gate beam", 1000);
        house.asked("gate", "Kitchen window broken", 1012);
        let first = house.says(nobody(1), 1021).unwrap();
        assert!(first.starts_with("Gate beam. No threat."), "{first}");
        assert_eq!(house.says(nobody(1), 1030), None, "nothing new");
        let second = house.says(nobody(2), 1040).unwrap();
        assert!(second.starts_with("Kitchen window broken. No threat."));
        assert_eq!(house.says(nobody(2), 1100), None);

        let mut house = House(Engine::default());
        house.asked("gate", "Gate beam", 1000);
        house.asked("gate", "Kitchen window broken", 1012);
        let both = house.says(nobody(2), 1040).unwrap();
        assert!(both.starts_with("Gate beam. Kitchen window broken. No threat."));
        assert_eq!(house.says(nobody(1), 1041), None, "the first came last");
    }

    #[test]
    fn an_alarm_and_a_request_are_both_read_out_whichever_was_first() {
        let window = || alarm(1000, &["Kitchen window"]);
        let nobody = || looked(answer(Seen::No, Threat::None), &["main_gate"], 2);
        let expected = "Kitchen window set off the alarm. Gate beam. No threat.";
        let mut house = House::alarm(window());
        house.asked("main_gate", "Gate beam", 1005);
        assert!(house.says(nobody(), 1010).unwrap().starts_with(expected));
        let mut house = House(Engine::default());
        house.asked("main_gate", "Gate beam", 995);
        house
            .0
            .alarm(&["main_gate".into()], window(), || "a".into());
        assert!(house.says(nobody(), 1010).unwrap().starts_with(expected));
    }

    #[test]
    fn no_threat_is_not_said_about_a_camera_nobody_looked_at() {
        let mut house = House(Engine::default());
        house.asked("yard", "Yard beam", 1000);
        let gate = looked(answer(Seen::No, Threat::None), &["gate"], 1);
        assert_eq!(house.says(gate, 1005), None);
        let gate = looked(answer(Seen::Yes, Threat::High), &["gate"], 1);
        let said = house.says(gate, 1010).unwrap();
        assert!(!said.contains("Yard beam"), "{said}");
        let yard = looked(answer(Seen::No, Threat::None), &["yard"], 1);
        let said = house.says(yard, 1020).unwrap();
        assert!(said.starts_with("Yard beam. No threat."), "{said}");
    }

    #[test]
    fn only_the_camera_the_ai_looked_at_is_named() {
        let mut house = House::camera();
        house.0.get_mut("a").unwrap().cameras.push("yard".into());
        let yard = looked(answer(Seen::Yes, Threat::High), &["yard"], 0);
        let said = house.says(yard, 1010).unwrap();
        assert!(said.starts_with("Seen on Yard. High threat."), "{said}");
    }

    #[test]
    fn many_requests_are_read_out_once_each_and_at_most_three() {
        let mut house = House(Engine::default());
        for (at, reason) in ["A", "B", "A", "C", "D", "E"].iter().enumerate() {
            house.asked("gate", reason, 1000 + at as u64);
        }
        let new = looked(answer(Seen::No, Threat::None), &["gate"], 6);
        let said = house.says(new, 1010).unwrap();
        assert!(said.starts_with("A. B. C. 2 more. No threat."), "{said}");
    }

    #[test]
    fn what_an_earlier_version_read_out_is_not_read_out_again() {
        let mut house = House(Engine::default());
        house.asked("gate", "Gate beam", 1000);
        let old = json!({ "threat": "none", "confirmed": false, "asked": 1 });
        house.0.get_mut("a").unwrap().spoken = serde_json::from_value(old).unwrap();
        house.asked("gate", "Window", 1030);
        let new = looked(answer(Seen::No, Threat::None), &["gate"], 2);
        let said = house.says(new, 1040).unwrap();
        assert!(said.starts_with("Window. No threat."), "{said}");
    }

    #[test]
    fn an_ai_that_did_not_answer_is_not_read_out() {
        let mut house = House::alarm(alarm(1000, &["Beam"]));
        let failed = Assessed {
            result: Assessment::failed(1008, "It took too long.".into(), "AI".into()),
            ..answer(Seen::No, Threat::None)
        };
        assert_eq!(house.says(failed, 1008), None);
        assert!(house.says(answer(Seen::No, Threat::None), 1068).is_some());
    }

    #[test]
    fn only_a_low_confidence_is_read_out() {
        for (confidence, level) in [
            (Confidence::Low, "Low threat, not very sure."),
            (Confidence::Medium, "Low threat."),
            (Confidence::High, "Low threat."),
        ] {
            let mut new = answer(Seen::Yes, Threat::Low);
            new.result.confidence = Some(confidence);
            let said = House::camera().says(new, 1000).unwrap();
            assert_eq!(
                said,
                format!("Seen on Main gate. {level} Adult walks to the closed gate.")
            );
        }
    }

    #[test]
    fn without_a_title_it_says_whether_someone_is_there() {
        let mut new = answer(Seen::Yes, Threat::Low);
        new.result.title.clear();
        assert_eq!(
            House::camera().says(new, 1000).unwrap(),
            "Seen on Main gate. Low threat. Confirmed: a person on the property."
        );
    }

    #[test]
    fn a_long_description_is_left_out_and_the_facts_go_along() {
        let mut house = House::alarm(alarm(1000, &["Beam"]));
        let mut new = answer(Seen::Yes, Threat::Medium);
        new.result.seen = "Someone walks along the wall. ".repeat(30);
        new.result.camera = Some("side_door".into());
        house.0.assessed("a", new, 1008);
        let announcement = house.0.announcements.pop().unwrap();
        assert!(!announcement.message.contains("Someone walks"));
        assert!(announcement.is_fresh(1008) && !announcement.is_fresh(1008 + FRESH));
        let payload: Value = serde_json::from_str(&announcement.payload()).unwrap();
        assert_eq!(
            payload,
            json!({
                "event_type": "announcement",
                "message": announcement.message,
                "incident": "a", "at": 1008, "threat": "medium", "confidence": "medium",
                "confirmed": true, "alarm": true, "cameras": ["main_gate"],
            })
        );
    }
}
