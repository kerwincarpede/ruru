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
    let alarm = incident.alarms.last();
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

fn place(incident: &Incident, new: &Assessed) -> String {
    match &new.result.camera {
        Some(camera) => on(std::slice::from_ref(camera)),
        None => on(&incident.cameras),
    }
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
    let asked = incident.requests.len();
    if !confirmed && threat == Threat::None && asked == 0 {
        return None;
    }
    let before = incident.spoken.as_ref();
    let cause = incident
        .requests
        .last()
        .filter(|_| before.is_none_or(|before| asked > before.asked));
    let more = before.is_none_or(|before| {
        threat > before.threat || (confirmed && !before.confirmed) || cause.is_some()
    });
    let spoken = Spoken {
        threat: before.map_or(threat, |before| before.threat.max(threat)),
        confirmed: confirmed || before.is_some_and(|before| before.confirmed),
        asked,
    };
    if !more {
        return Some((spoken, None));
    }
    let lead = match (cause, before) {
        (Some(asked), _) => went_off(incident, asked),
        (None, None) => format!("Seen on {}.", place(incident, new)),
        (None, Some(_)) => format!("Update from {}.", place(incident, new)),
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
        incident::{Alarm, Engine, tests::went_off as alarm},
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
