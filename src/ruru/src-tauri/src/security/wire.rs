use rumqttc::Publish;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    Assessment,
    config::{ALL_CAMERAS, Controls, GROUP, MAX_MINUTES},
    frigate::{Layout, ReviewEvent, parse_review},
    incident::Verdict,
    render,
    report::Report,
    store::valid_id,
};
use crate::{
    mqtt::{
        discovery::{Device, Message, base, camera_label, on_off},
        topics::Topics,
    },
    settings::{MAX_TILES, valid_camera_name},
};

const MAX_REASON: usize = 200;
const NOT_ASSESSED: &str = "not assessed";
const MAX_PAYLOAD: usize = 64 * 1024;
const REQUEST_FIELDS: [&str; 5] = ["cameras", "group", "near", "minutes", "reason"];

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    #[serde(default)]
    pub cameras: Vec<String>,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub near: Vec<String>,
    pub minutes: u8,
    pub reason: String,
}

impl Request {
    fn parse(payload: &[u8]) -> Result<Self, String> {
        let mut request: Self = serde_json::from_slice(payload).map_err(|err| err.to_string())?;
        request.reason = request.reason.trim().to_string();
        if request.cameras.is_empty() == request.group.is_none() {
            return Err("name either cameras or a group".into());
        }
        for cameras in [&request.cameras, &request.near] {
            if cameras.len() > MAX_TILES || !cameras.iter().all(|name| valid_camera_name(name)) {
                return Err("a camera name is not valid".into());
            }
        }
        if !(1..=MAX_MINUTES).contains(&request.minutes) {
            return Err(format!("minutes must be from 1 to {MAX_MINUTES}"));
        }
        if request.reason.is_empty()
            || request.reason.chars().count() > MAX_REASON
            || request.reason.chars().any(char::is_control)
        {
            return Err(format!("give a reason of up to {MAX_REASON} characters"));
        }
        Ok(request)
    }

    pub fn recent(target: &str, minutes: u8, reason: &str) -> Self {
        let (cameras, group) = match target.strip_prefix(GROUP) {
            Some(group) => (Vec::new(), Some(group.to_string())),
            None if target == ALL_CAMERAS => (Vec::new(), None),
            None => (vec![target.to_string()], None),
        };
        Self {
            cameras,
            group,
            near: Vec::new(),
            minutes,
            reason: reason.into(),
        }
    }

    pub fn nearest(&self, cameras: &[String]) -> (Vec<String>, Option<String>) {
        let mut near: Vec<String> = Vec::new();
        let mut unknown = None;
        for name in &self.near {
            if !cameras.contains(name) {
                unknown.get_or_insert_with(|| name.clone());
            } else if !near.contains(name) {
                near.push(name.clone());
            }
        }
        (near, unknown)
    }

    pub fn resolve(&self, layout: Option<&Layout>) -> Result<Vec<String>, String> {
        let Some(layout) = layout else {
            return if self.cameras.is_empty() {
                Err("Frigate has not listed its cameras yet.".into())
            } else {
                Ok(self.cameras.clone())
            };
        };
        if let Some(group) = &self.group {
            return layout
                .groups
                .get(group)
                .cloned()
                .ok_or_else(|| format!("Frigate has no camera group called {group}."));
        }
        if self.cameras.is_empty() {
            return if layout.cameras.is_empty() {
                Err("Frigate has no enabled cameras.".into())
            } else {
                Ok(layout.cameras.clone())
            };
        }
        match self
            .cameras
            .iter()
            .find(|name| !layout.cameras.contains(name))
        {
            Some(name) => Err(format!("Frigate has no enabled camera called {name}.")),
            None => Ok(self.cameras.clone()),
        }
    }
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    pub incident: String,
    pub response: Verdict,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Input {
    Review(ReviewEvent),
    Request(Request),
    Response(Answer),
    Analysis(bool),
    Minutes(u8),
    Target(String),
    Analyse,
    HomeAssistantStarted,
    FrigateStarted,
}

pub struct Wire {
    topics: Topics,
    device: Device,
    reviews: String,
    frigate_status: String,
}

impl Wire {
    pub fn new(topics: Topics, device: Device, frigate_prefix: &str) -> Self {
        let prefix = frigate_prefix.trim_matches('/');
        Self {
            topics,
            device,
            reviews: format!("{prefix}/reviews"),
            frigate_status: format!("{prefix}/available"),
        }
    }

    pub fn topic(&self, suffix: &str) -> String {
        self.topics.own(&format!("security/{suffix}"))
    }

    pub fn client_id(&self) -> String {
        format!("ruru-{}-security", self.topics.device_id())
    }

    pub fn subscriptions(&self) -> Vec<String> {
        vec![
            self.reviews.clone(),
            self.topic("request"),
            self.topic("response"),
            self.topic("command/+"),
            self.topics.home_assistant_status(),
        ]
    }

    pub fn frigate_status(&self) -> &str {
        &self.frigate_status
    }

    pub fn read(&self, publish: &Publish) -> Result<Option<Input>, String> {
        if publish.retain || publish.dup {
            return Ok(None);
        }
        let payload = publish.payload.as_ref();
        if publish.topic == self.reviews {
            return Ok(parse_review(payload).map(Input::Review));
        }
        if payload.len() > MAX_PAYLOAD {
            return Err("A message was too large.".into());
        }
        if publish.topic == self.topics.home_assistant_status() {
            return Ok((payload == b"online").then_some(Input::HomeAssistantStarted));
        }
        if publish.topic == self.frigate_status {
            return Ok((payload == b"online").then_some(Input::FrigateStarted));
        }
        if publish.topic == self.topic("request") {
            return Request::parse(payload)
                .map(|request| Some(Input::Request(request)))
                .map_err(|err| format!("A request was not understood: {err}."));
        }
        if publish.topic == self.topic("response") {
            return serde_json::from_slice::<Answer>(payload)
                .ok()
                .filter(|answer| valid_id(&answer.incident))
                .map(|answer| Some(Input::Response(answer)))
                .ok_or_else(|| "A response was not understood.".into());
        }
        let text = std::str::from_utf8(payload).unwrap_or_default();
        let input = if publish.topic == self.topic("command/analysis") {
            match text {
                "ON" => Some(Input::Analysis(true)),
                "OFF" => Some(Input::Analysis(false)),
                _ => None,
            }
        } else if publish.topic == self.topic("command/minutes") {
            text.parse::<f64>()
                .ok()
                .filter(|n| n.fract() == 0.0 && (1.0..=f64::from(MAX_MINUTES)).contains(n))
                .map(|n| Input::Minutes(n as u8))
        } else if publish.topic == self.topic("command/cameras") {
            (!text.is_empty() && text.len() <= 256).then(|| Input::Target(text.into()))
        } else if publish.topic == self.topic("command/analyse") {
            (text == "PRESS").then_some(Input::Analyse)
        } else {
            None
        };
        Ok(input)
    }

    fn entity(&self, component: &str, object: &str, name: &str, extra: Value) -> Message {
        let mut config: Map<String, Value> = base(&self.topics, &self.device, object, name);
        config.insert(
            "availability_topic".into(),
            self.topic("availability").into(),
        );
        if let Value::Object(extra) = extra {
            config.extend(extra);
        }
        Message::retained(
            self.topics.discovery(component, object),
            Value::Object(config).to_string(),
        )
    }

    pub fn discovery(&self, layout: Option<&Layout>, controls: &Controls) -> Vec<Message> {
        vec![
            self.entity(
                "switch",
                "incident_analysis",
                "Incident analysis",
                json!({
                    "state_topic": self.topic("analysis/state"),
                    "command_topic": self.topic("command/analysis"),
                    "icon": "mdi:shield-search", "qos": 1, "retain": false,
                }),
            ),
            self.entity(
                "number",
                "minutes_to_analyse",
                "Minutes to analyse",
                json!({
                    "state_topic": self.topic("minutes/state"),
                    "command_topic": self.topic("command/minutes"),
                    "min": 1, "max": MAX_MINUTES, "step": 1, "mode": "box",
                    "unit_of_measurement": "min", "icon": "mdi:history",
                    "qos": 1, "retain": false,
                }),
            ),
            self.entity(
                "select",
                "cameras_to_analyse",
                "Cameras to analyse",
                json!({
                    "state_topic": self.topic("cameras/state"),
                    "json_attributes_topic": self.topic("cameras/attributes"),
                    "command_topic": self.topic("command/cameras"),
                    "options": targets(layout, controls),
                    "icon": "mdi:cctv", "qos": 1, "retain": false,
                }),
            ),
            self.entity(
                "button",
                "analyse_recent_events",
                "Analyse recent events",
                json!({
                    "command_topic": self.topic("command/analyse"),
                    "payload_press": "PRESS", "icon": "mdi:magnify-scan",
                    "qos": 1, "retain": false,
                }),
            ),
            self.entity(
                "sensor",
                "incident",
                "Incident",
                json!({
                    "state_topic": self.topic("incident/state"),
                    "json_attributes_topic": self.topic("incident/attributes"),
                    "device_class": "enum", "options": ["none", "open", "ended"],
                    "icon": "mdi:shield-alert",
                }),
            ),
            self.entity(
                "image",
                "incident_picture",
                "Incident picture",
                json!({
                    "image_topic": self.topic("picture"),
                    "content_type": "image/jpeg",
                }),
            ),
            self.entity(
                "sensor",
                "threat_level",
                "Threat level",
                json!({
                    "state_topic": self.topic("threat/state"),
                    "json_attributes_topic": self.topic("threat/attributes"),
                    "device_class": "enum",
                    "options": ["none", "low", "medium", "high", NOT_ASSESSED],
                    "icon": "mdi:shield-half-full",
                }),
            ),
            self.entity(
                "sensor",
                "assessments_in_the_last_hour",
                "Assessments in the last hour",
                json!({
                    "state_topic": self.topic("assessments/state"),
                    "state_class": "measurement", "icon": "mdi:counter",
                    "entity_category": "diagnostic",
                }),
            ),
            self.entity(
                "sensor",
                "last_report",
                "Last report",
                json!({
                    "state_topic": self.topic("report/state"),
                    "json_attributes_topic": self.topic("report/attributes"),
                    "icon": "mdi:file-document-alert",
                }),
            ),
            self.entity(
                "image",
                "last_report_picture",
                "Last report picture",
                json!({
                    "image_topic": self.topic("report/picture"),
                    "content_type": "image/jpeg",
                }),
            ),
            self.threat_detected(),
            self.entity(
                "event",
                "announcement",
                "Announcement",
                json!({
                    "state_topic": self.topic("announcement"),
                    "event_types": ["announcement"],
                    "icon": "mdi:bullhorn", "qos": 1,
                }),
            ),
            self.entity(
                "binary_sensor",
                "agent_fault",
                "Agent fault",
                json!({
                    "state_topic": self.topic("fault/state"),
                    "json_attributes_topic": self.topic("fault/attributes"),
                    "device_class": "problem", "entity_category": "diagnostic",
                }),
            ),
        ]
    }

    fn threat_detected(&self) -> Message {
        let mut config: Map<String, Value> = base(
            &self.topics,
            &self.device,
            "threat_detected",
            "Threat detected",
        );
        config.remove("availability_topic");
        for (key, value) in [
            ("state_topic", json!(self.topic("detected/state"))),
            (
                "json_attributes_topic",
                json!(self.topic("detected/attributes")),
            ),
            (
                "availability",
                json!([
                    { "topic": self.topic("availability") },
                    { "topic": self.topic("detected/availability") },
                ]),
            ),
            ("availability_mode", json!("all")),
            ("device_class", json!("occupancy")),
            ("icon", json!("mdi:shield-account")),
        ] {
            config.insert(key.into(), value);
        }
        Message::retained(
            self.topics.discovery("binary_sensor", "threat_detected"),
            Value::Object(config).to_string(),
        )
    }

    pub fn detected(&self, available: bool, on: bool, attributes: &Value) -> Vec<Message> {
        vec![
            Message::retained(self.topic("detected/attributes"), attributes.to_string()),
            Message::retained(self.topic("detected/state"), on_off(on)),
            Message::retained(
                self.topic("detected/availability"),
                if available { "online" } else { "offline" },
            ),
        ]
    }

    pub fn states(
        &self,
        controls: &Controls,
        incident: &str,
        attributes: Value,
        fault: Option<&str>,
    ) -> Vec<Message> {
        let message =
            |suffix: &str, payload: String| Message::retained(self.topic(suffix), payload);
        vec![
            message("analysis/state", on_off(controls.analysis).into()),
            message("minutes/state", controls.minutes.to_string()),
            message("cameras/state", controls.target.clone()),
            message(
                "cameras/attributes",
                json!({ "request_fields": REQUEST_FIELDS }).to_string(),
            ),
            message("incident/state", incident.into()),
            message("incident/attributes", attributes.to_string()),
            message("fault/state", on_off(fault.is_some()).into()),
            message("fault/attributes", json!({ "message": fault }).to_string()),
        ]
    }

    pub fn assessments(
        &self,
        incident: Option<&str>,
        last: Option<&Assessment>,
        count: usize,
    ) -> Vec<Message> {
        let state = last
            .and_then(|last| last.threat)
            .map_or(NOT_ASSESSED, |threat| threat.name());
        let attributes = last.map_or(json!({}), |last| {
            json!({
                "incident": incident,
                "at": last.at,
                "confidence": last.confidence,
                "seen": last.seen,
                "why": last.why,
                "model": last.model,
            })
        });
        vec![
            Message::retained(self.topic("threat/state"), state),
            Message::retained(self.topic("threat/attributes"), attributes.to_string()),
            Message::retained(self.topic("assessments/state"), count.to_string()),
        ]
    }

    pub fn report(&self, report: Option<&Report>) -> Vec<Message> {
        let (state, attributes) = match report {
            Some(report) => (render::headline(report), render::attributes(report)),
            None => ("none".into(), json!({})),
        };
        vec![
            Message::retained(self.topic("report/state"), state),
            Message::retained(self.topic("report/attributes"), attributes.to_string()),
        ]
    }

    pub fn cleanup(&self) -> Vec<Message> {
        let mut messages = self.discovery(None, &Controls::default());
        messages.extend(self.states(&Controls::default(), "none", Value::Null, None));
        messages.extend(self.assessments(None, None, 0));
        messages.extend(self.report(None));
        messages.extend(self.detected(false, false, &Value::Null));
        for message in &mut messages {
            message.payload.clear();
        }
        for topic in ["picture", "report/picture", "availability"] {
            messages.push(Message::retained(self.topic(topic), ""));
        }
        messages
    }
}

pub fn target_label(target: &str) -> String {
    match target.strip_prefix(GROUP) {
        Some(group) => group.into(),
        None if target == ALL_CAMERAS => "all cameras".into(),
        None => camera_label(target),
    }
}

pub fn targets(layout: Option<&Layout>, controls: &Controls) -> Vec<String> {
    let mut targets = vec![ALL_CAMERAS.to_string()];
    if let Some(layout) = layout {
        targets.extend(layout.groups.keys().map(|name| format!("{GROUP}{name}")));
        targets.extend(layout.cameras.iter().cloned());
    }
    if !targets.contains(&controls.target) {
        targets.push(controls.target.clone());
    }
    targets
}

#[cfg(test)]
mod tests {
    use rumqttc::QoS;

    use super::*;

    fn wire() -> Wire {
        Wire::new(
            Topics::new("0123456789ab", "homeassistant"),
            Device {
                name: "Ruru".into(),
                version: "1.0.0".into(),
            },
            "frigate",
        )
    }

    fn read(topic: &str, payload: &str) -> Result<Option<Input>, String> {
        wire().read(&Publish::new(topic, QoS::AtLeastOnce, payload))
    }

    fn layout() -> Layout {
        Layout {
            cameras: vec!["front_door".into(), "yard".into()],
            groups: [("Front".to_string(), vec!["front_door".to_string()])].into(),
            ..Layout::default()
        }
    }

    const REQUEST: &str = "ruru/0123456789ab/security/request";
    const RESPONSE: &str = "ruru/0123456789ab/security/response";

    #[test]
    fn requests_name_cameras_or_a_group() {
        let text = r#"{"cameras":["front_door"],"minutes":10,"reason":"Gate beam"}"#;
        let Ok(Some(Input::Request(request))) = read(REQUEST, text) else {
            panic!("the request was not read");
        };
        assert_eq!(request.minutes, 10);
        assert!(request.near.is_empty(), "as before");
        assert_eq!(request.resolve(Some(&layout())).unwrap(), ["front_door"]);
        let Ok(Some(Input::Request(request))) =
            read(REQUEST, r#"{"group":"Front","minutes":1,"reason":"PIR"}"#)
        else {
            panic!("the request was not read");
        };
        assert_eq!(request.resolve(Some(&layout())).unwrap(), ["front_door"]);
        assert!(request.resolve(None).is_err());
    }

    #[test]
    fn a_request_says_which_of_its_cameras_are_nearest() {
        let text = r#"{"cameras":["front_door","yard"],"near":["yard","shed","yard"],
            "minutes":10,"reason":"Gate beam"}"#;
        let Ok(Some(Input::Request(request))) = read(REQUEST, text) else {
            panic!("the request was not read");
        };
        let cameras = request.resolve(Some(&layout())).unwrap();
        assert_eq!(cameras, ["front_door", "yard"]);
        assert_eq!(
            request.nearest(&cameras),
            (vec!["yard".into()], Some("shed".into())),
            "one it does not look at costs no pictures"
        );
        assert_eq!(request.nearest(&cameras[..1]).0, Vec::<String>::new());
    }

    #[test]
    fn malformed_requests_are_refused() {
        for bad in [
            "",
            "PRESS",
            r#"{"cameras":[],"minutes":10,"reason":"x"}"#,
            r#"{"cameras":["a"],"group":"b","minutes":10,"reason":"x"}"#,
            r#"{"cameras":["a"],"minutes":0,"reason":"x"}"#,
            r#"{"cameras":["a"],"minutes":61,"reason":"x"}"#,
            r#"{"cameras":["a"],"minutes":10,"reason":" "}"#,
            r#"{"cameras":["a"],"minutes":10,"reason":"a\nb"}"#,
            r#"{"cameras":[" "],"minutes":10,"reason":"x"}"#,
            r#"{"cameras":["a"],"near":[" "],"minutes":10,"reason":"x"}"#,
            r#"{"cameras":["a"],"near":"a","minutes":10,"reason":"x"}"#,
            r#"{"cameras":["a"],"minutes":10,"reason":"x","clip":true}"#,
        ] {
            assert!(read(REQUEST, bad).is_err(), "{bad}");
        }
        assert!(read(RESPONSE, r#"{"incident":"../x","response":"confirmed"}"#).is_err());
        assert!(read(RESPONSE, r#"{"incident":"17-ab","response":"maybe"}"#).is_err());
        assert_eq!(
            read(RESPONSE, r#"{"incident":"17-ab","response":"dismissed"}"#),
            Ok(Some(Input::Response(Answer {
                incident: "17-ab".into(),
                response: Verdict::Dismissed,
            })))
        );
    }

    #[test]
    fn retained_and_redelivered_messages_are_ignored() {
        let text = r#"{"cameras":["a"],"minutes":10,"reason":"x"}"#;
        let mut publish = Publish::new(REQUEST, QoS::AtLeastOnce, text);
        publish.retain = true;
        assert_eq!(wire().read(&publish), Ok(None));
        publish.retain = false;
        publish.dup = true;
        assert_eq!(wire().read(&publish), Ok(None));
    }

    #[test]
    fn unknown_cameras_are_refused_unless_frigate_is_down() {
        let request = Request {
            cameras: vec!["gone".into()],
            group: None,
            near: Vec::new(),
            minutes: 1,
            reason: "x".into(),
        };
        assert_eq!(
            request.resolve(Some(&layout())),
            Err("Frigate has no enabled camera called gone.".into())
        );
        assert_eq!(request.resolve(None).unwrap(), ["gone"]);
    }

    #[test]
    fn commands_change_the_controls() {
        let command = |name: &str, payload: &str| {
            read(
                &format!("ruru/0123456789ab/security/command/{name}"),
                payload,
            )
            .unwrap()
        };
        assert_eq!(command("analysis", "OFF"), Some(Input::Analysis(false)));
        assert_eq!(command("analysis", "off?"), None);
        assert_eq!(command("minutes", "15.0"), Some(Input::Minutes(15)));
        assert_eq!(command("minutes", "61"), None);
        assert_eq!(command("minutes", "NaN"), None);
        assert_eq!(command("analyse", "PRESS"), Some(Input::Analyse));
        assert_eq!(
            command("cameras", "Group: Front"),
            Some(Input::Target("Group: Front".into()))
        );
    }

    #[test]
    fn the_button_asks_about_the_chosen_cameras() {
        let mut controls = Controls::default();
        let resolve = |controls: &Controls| {
            Request::recent(&controls.target, controls.minutes, "Requested")
                .resolve(Some(&layout()))
                .unwrap()
        };
        assert_eq!(resolve(&controls), ["front_door", "yard"]);
        controls.target = "Group: Front".into();
        assert_eq!(resolve(&controls), ["front_door"]);
        controls.target = "yard".into();
        assert_eq!(resolve(&controls), ["yard"]);
        assert_eq!(
            targets(Some(&layout()), &controls),
            ["All cameras", "Group: Front", "front_door", "yard"]
        );
    }

    #[test]
    fn every_entity_is_announced_on_the_ruru_device_and_cleaned_up() {
        let wire = wire();
        let messages = wire.discovery(Some(&layout()), &Controls::default());
        let topics: Vec<_> = messages.iter().map(|m| m.topic.as_str()).collect();
        assert_eq!(
            topics,
            [
                "homeassistant/switch/0123456789ab/incident_analysis/config",
                "homeassistant/number/0123456789ab/minutes_to_analyse/config",
                "homeassistant/select/0123456789ab/cameras_to_analyse/config",
                "homeassistant/button/0123456789ab/analyse_recent_events/config",
                "homeassistant/sensor/0123456789ab/incident/config",
                "homeassistant/image/0123456789ab/incident_picture/config",
                "homeassistant/sensor/0123456789ab/threat_level/config",
                "homeassistant/sensor/0123456789ab/assessments_in_the_last_hour/config",
                "homeassistant/sensor/0123456789ab/last_report/config",
                "homeassistant/image/0123456789ab/last_report_picture/config",
                "homeassistant/binary_sensor/0123456789ab/threat_detected/config",
                "homeassistant/event/0123456789ab/announcement/config",
                "homeassistant/binary_sensor/0123456789ab/agent_fault/config",
            ]
        );
        for message in &messages {
            let config: Value = serde_json::from_str(&message.payload).unwrap();
            if message.topic.contains("threat_detected") {
                assert_eq!(config["device_class"], "occupancy", "detected or clear");
            }
            assert_eq!(config["device"]["identifiers"][0], "ruru_0123456789ab");
            let availability = config
                .get("availability_topic")
                .unwrap_or(&config["availability"][0]["topic"]);
            assert_eq!(availability, "ruru/0123456789ab/security/availability");
        }
        let choices: Value = serde_json::from_str(&messages[2].payload).unwrap();
        let states = wire.states(&Controls::default(), "none", Value::Null, None);
        let told = states
            .iter()
            .find(|m| choices["json_attributes_topic"] == m.topic)
            .unwrap();
        let fields: Value = serde_json::from_str(&told.payload).unwrap();
        assert!(told.retain);
        for field in fields["request_fields"].as_array().unwrap() {
            let mut asked = json!({ "cameras": ["yard"], "minutes": 1, "reason": "x" });
            if field == "near" {
                asked["near"] = json!(["yard"]);
            } else if field == "group" {
                asked = json!({ "group": "Front", "minutes": 1, "reason": "x" });
            }
            assert!(!asked[field.as_str().unwrap()].is_null());
            assert!(read(REQUEST, &asked.to_string()).is_ok(), "{field}");
        }
        assert!(
            fields["request_fields"]
                .as_array()
                .unwrap()
                .contains(&json!("near"))
        );
        let cleanup = wire.cleanup();
        assert!(cleanup.iter().all(|m| m.payload.is_empty() && m.retain));
        for topic in topics {
            assert!(cleanup.iter().any(|m| m.topic == topic));
        }
    }
}
