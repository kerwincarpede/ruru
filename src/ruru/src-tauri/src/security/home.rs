use std::{
    collections::{BTreeMap, VecDeque},
    sync::Arc,
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    sync::mpsc::UnboundedSender,
    time::{Instant, timeout, timeout_at},
};
use tokio_tungstenite::{
    WebSocketStream, client_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

use super::{HomeEntity, HomeInput, assess::local};
use crate::settings::normalise_frigate_url;

pub const BEFORE: u64 = 10 * 60;
pub const MAX_ENTITIES: usize = 200;
const ANSWER: Duration = Duration::from_secs(10);
const PING: Duration = Duration::from_secs(20);
const REFUSED_RETRY: Duration = Duration::from_secs(5 * 60);
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const MAX_LISTED: usize = 5000;
const MAX_CHANGES: usize = 2000;
const TOLD: usize = 80;
const TOLD_EACH: usize = 12;
const MAX_STATE: usize = 64;
const MAX_NAME: usize = 80;
const PROBE: &str = "sensor.ruru_checks_that_it_cannot_control_anything";

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug))]
#[serde(default)]
pub struct Home {
    pub url: String,
    pub token: String,
    pub entities: Vec<String>,
    pub alarm: String,
    pub cameras: Vec<String>,
}

fn valid_entity(id: &str) -> bool {
    let part = |text: &str| {
        !text.is_empty()
            && text
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    };
    id.len() <= 255
        && id
            .split_once('.')
            .is_some_and(|(domain, name)| part(domain) && part(name))
}

impl Home {
    pub fn chosen(&self) -> bool {
        !self.url.is_empty() && !self.token.is_empty() && !self.followed().is_empty()
    }

    pub fn has_alarm(&self) -> bool {
        self.chosen() && !self.alarm.is_empty()
    }

    pub fn followed(&self) -> Vec<String> {
        let mut all = self.entities.clone();
        if !self.alarm.is_empty() && !all.contains(&self.alarm) {
            all.push(self.alarm.clone());
        }
        all
    }

    pub fn keep(&self, changes: &mut Vec<Change>) {
        let followed = self.followed();
        changes.retain(|change| followed.contains(&change.id));
        for change in changes {
            if is_person(&change.id) {
                change.what = self.person(&change.id);
            }
        }
    }

    pub fn told(&self, changes: &[Change]) -> Vec<Value> {
        let mut changes = changes.to_vec();
        self.keep(&mut changes);
        told(&changes)
    }

    fn person(&self, id: &str) -> String {
        let place = self
            .entities
            .iter()
            .filter(|id| is_person(id))
            .position(|other| other == id);
        format!("Person or phone {}", place.unwrap_or_default() + 1)
    }

    pub fn same_connection(&self, other: &Self) -> bool {
        (&self.url, &self.token, self.followed()) == (&other.url, &other.token, other.followed())
    }

    pub fn watches(&self, camera: &str) -> bool {
        self.cameras.is_empty() || self.cameras.iter().any(|name| name == camera)
    }

    pub fn sign_in(&mut self, url: &str, token: Option<String>) -> Result<(), String> {
        let url = if url.trim().is_empty() {
            String::new()
        } else {
            normalise_frigate_url(url)
                .map_err(|_| "Enter a Home Assistant address starting with http:// or https://.")?
        };
        let token = token.unwrap_or_default().trim().to_string();
        if token.len() > 1024 || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("That Home Assistant token is not valid.".into());
        }
        let kept = if url == self.url { &self.token } else { "" };
        let token = if token.is_empty() {
            kept.to_string()
        } else {
            token
        };
        *self = if url.is_empty() {
            Self::default()
        } else {
            Self {
                url,
                token,
                ..self.clone()
            }
        };
        Ok(())
    }

    pub fn set(&mut self, input: HomeInput) -> Result<(), String> {
        self.sign_in(&input.url, input.token)?;
        if self.url.is_empty() {
            return Ok(());
        }
        if self.token.is_empty() {
            return Err("Enter the Home Assistant token.".into());
        }
        if input.entities.len() > MAX_ENTITIES {
            return Err(format!(
                "Choose at most {MAX_ENTITIES} Home Assistant entities."
            ));
        }
        if !input.entities.iter().all(|id| valid_entity(id)) {
            return Err("A chosen Home Assistant entity is not valid.".into());
        }
        let is_alarm =
            valid_entity(&input.alarm) && input.alarm.starts_with("alarm_control_panel.");
        if !input.alarm.is_empty() && !is_alarm {
            return Err("The chosen Home Assistant alarm is not valid.".into());
        }
        self.entities = input.entities;
        self.alarm = input.alarm;
        self.cameras = input.cameras;
        Ok(())
    }
}

pub fn is_armed(state: &str) -> bool {
    state.starts_with("armed") || matches!(state, "pending" | "triggered")
}

pub fn is_known(state: &str) -> bool {
    !matches!(state, "" | "unknown" | "unavailable")
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Memory {
    pub alarm: Option<String>,
    pub own: bool,
    pub confirmed: Option<u64>,
    pub ai_down: bool,
    pub armed_since: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    pub id: String,
    pub at: u64,
    pub what: String,
    pub state: String,
}

#[derive(Debug)]
pub enum Heard {
    Up,
    States(Value),
    Down(String),
}

#[derive(Debug, PartialEq, Eq)]
enum Lost {
    Refused(String),
    SignIn(String),
    Other(String),
}

impl Lost {
    fn why(self) -> String {
        match self {
            Self::Refused(why) | Self::SignIn(why) | Self::Other(why) => why,
        }
    }
}

struct Session {
    socket: WebSocketStream<Box<dyn Stream>>,
    next: u64,
}

fn other(why: impl std::fmt::Display) -> Lost {
    Lost::Other(format!("Home Assistant does not answer: {why}"))
}

async fn open(url: &str) -> Result<WebSocketStream<Box<dyn Stream>>, Lost> {
    let mut address = url::Url::parse(url).map_err(other)?;
    let secure = address.scheme() == "https";
    let host = address.host_str().unwrap_or_default().to_string();
    let port = address.port_or_known_default().unwrap_or(8123);
    let _ = address.set_scheme(if secure { "wss" } else { "ws" });
    address
        .path_segments_mut()
        .map_err(|()| other("the address cannot be used."))?
        .pop_if_empty()
        .extend(["api", "websocket"]);
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let stream = TcpStream::connect((bare, port)).await.map_err(other)?;
    let stream: Box<dyn Stream> = if secure {
        let config = crate::mqtt::client::trusted().map_err(|err| other(&err))?;
        let name = rustls::pki_types::ServerName::try_from(bare.to_string()).map_err(other)?;
        let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        Box::new(connector.connect(name, stream).await.map_err(other)?)
    } else {
        Box::new(stream)
    };
    let limits = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    client_async_with_config(address.as_str(), stream, Some(limits))
        .await
        .map(|(socket, _)| socket)
        .map_err(other)
}

impl Session {
    async fn read(&mut self) -> Result<Value, Lost> {
        loop {
            match self.socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    return serde_json::from_str(text.as_str()).map_err(other);
                }
                Some(Ok(Message::Close(_))) | None => {
                    return Err(other("the connection was closed."));
                }
                Some(Ok(_)) => {}
                Some(Err(err)) => return Err(other(err)),
            }
        }
    }

    async fn send(&mut self, message: Value) -> Result<(), Lost> {
        self.socket
            .send(Message::text(message.to_string()))
            .await
            .map_err(other)
    }

    async fn begin(&mut self, mut message: Value) -> Result<u64, Lost> {
        self.next += 1;
        message["id"] = self.next.into();
        self.send(message).await?;
        Ok(self.next)
    }

    async fn ask(&mut self, message: Value) -> Result<Value, Lost> {
        let id = self.begin(message).await?;
        loop {
            let answer = self.read().await?;
            if answer["type"] == "result" && answer["id"] == id {
                return Ok(answer);
            }
        }
    }
}

async fn sign_in(home: &Home) -> Result<Session, Lost> {
    let mut session = Session {
        socket: open(&home.url).await?,
        next: 0,
    };
    if session.read().await?["type"] != "auth_required" {
        return Err(other("the address is not Home Assistant's."));
    }
    session
        .send(json!({ "type": "auth", "access_token": home.token }))
        .await?;
    match session.read().await?["type"].as_str() {
        Some("auth_ok") => {}
        Some("auth_invalid") => {
            return Err(Lost::SignIn(
                "Home Assistant refused the token. Enter another one.".into(),
            ));
        }
        _ => return Err(other("it gave an unexpected answer.")),
    }
    let answer = session
        .ask(json!({
            "type": "call_service", "domain": "homeassistant", "service": "update_entity",
            "service_data": { "entity_id": PROBE },
        }))
        .await?;
    if answer["error"]["code"] == "unauthorized" {
        return Ok(session);
    }
    Err(Lost::Refused(
        "This Home Assistant token can control entities, so Ruru does not use it. Use a token of a user whose only group is Read Only.".into(),
    ))
}

async fn start(home: &Home) -> Result<Session, Lost> {
    timeout(ANSWER, sign_in(home))
        .await
        .unwrap_or_else(|_| Err(other("it took too long.")))
}

async fn follow_once(
    home: &Home,
    hear: &(impl Fn(Heard) + Send + Sync),
    up: &mut bool,
) -> Result<(), Lost> {
    let mut session = start(home).await?;
    let subscription = session
        .begin(json!({ "type": "subscribe_entities", "entity_ids": home.followed() }))
        .await?;
    let mut ping_at = Instant::now() + PING;
    let mut waiting = false;
    loop {
        let message = match timeout_at(ping_at, session.read()).await {
            Ok(message) => message?,
            Err(_) if waiting => return Err(other("the connection went quiet.")),
            Err(_) => {
                session.begin(json!({ "type": "ping" })).await?;
                waiting = true;
                ping_at = Instant::now() + ANSWER;
                continue;
            }
        };
        waiting = false;
        ping_at = Instant::now() + PING;
        if message["id"] != subscription {
            continue;
        }
        if message["type"] == "event" {
            if !*up {
                *up = true;
                hear(Heard::Up);
            }
            hear(Heard::States(message["event"].clone()));
        } else if message["type"] == "result" && message["success"] != true {
            return Err(other("it does not let Ruru follow the entities."));
        }
    }
}

pub async fn follow(home: Home, hear: impl Fn(Heard) + Send + Sync) {
    let mut attempt = 0;
    loop {
        let mut up = false;
        let Err(lost) = follow_once(&home, &hear, &mut up).await else {
            return;
        };
        if up {
            attempt = 0;
        }
        let wait = match &lost {
            Lost::SignIn(_) => None,
            Lost::Refused(_) => Some(REFUSED_RETRY),
            Lost::Other(_) => Some(crate::mqtt::client::backoff(attempt)),
        };
        hear(Heard::Down(lost.why()));
        let Some(wait) = wait else { return };
        tokio::time::sleep(wait).await;
        attempt = attempt.saturating_add(1);
    }
}

pub fn follower(
    home: Home,
    generation: u64,
    events: UnboundedSender<super::agent::Event>,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(follow(home, move |heard| {
        let _ = events.send(super::agent::Event::Home(generation, heard));
    }))
}

pub async fn list(home: &Home) -> Result<Vec<HomeEntity>, String> {
    let found = timeout(ANSWER * 2, async {
        let mut session = start(home).await?;
        session.ask(json!({ "type": "get_states" })).await
    })
    .await
    .unwrap_or_else(|_| Err(other("it took too long.")))
    .map_err(Lost::why)?;
    let mut entities: Vec<HomeEntity> = found["result"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|state| {
            let id = state["entity_id"].as_str().filter(|id| valid_entity(id))?;
            let name = state["attributes"]["friendly_name"].as_str().unwrap_or(id);
            Some(HomeEntity {
                id: id.into(),
                name: clean(name, MAX_NAME),
            })
        })
        .take(MAX_LISTED)
        .collect();
    entities.sort_by_key(|entity| (entity.name.to_lowercase(), entity.id.clone()));
    Ok(entities)
}

fn clean(text: &str, most: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(most)
        .collect()
}

#[derive(Debug, Clone, Default)]
struct Known {
    state: String,
    name: String,
    class: String,
    unit: String,
}

impl Known {
    fn take(&mut self, attributes: &Value) {
        for (field, name) in [
            (&mut self.name, "friendly_name"),
            (&mut self.class, "device_class"),
            (&mut self.unit, "unit_of_measurement"),
        ] {
            if let Some(text) = attributes[name].as_str() {
                *field = clean(text, MAX_NAME);
            }
        }
    }

    fn says(&self, id: &str, state: &str) -> String {
        let domain = id.split('.').next().unwrap_or_default();
        let word = match (domain, self.class.as_str(), state) {
            (_, _, "unknown" | "unavailable") => state,
            ("person" | "device_tracker", _, "home") => "home",
            ("person" | "device_tracker", ..) => "away",
            ("binary_sensor", "door" | "window" | "garage_door" | "opening", "on") => "open",
            ("binary_sensor", "door" | "window" | "garage_door" | "opening", "off") => "closed",
            ("binary_sensor", "motion" | "occupancy" | "presence" | "vibration", "on") => {
                "detected"
            }
            ("binary_sensor", "motion" | "occupancy" | "presence" | "vibration", "off") => "clear",
            _ => state,
        };
        if self.unit.is_empty() || word != state {
            word.into()
        } else {
            format!("{word} {}", self.unit)
        }
    }
}

#[derive(Debug, Default)]
pub struct Activity {
    pub connected: bool,
    known: BTreeMap<String, Known>,
    changes: VecDeque<Change>,
    down_until: u64,
}

fn is_person(id: &str) -> bool {
    id.starts_with("person.") || id.starts_with("device_tracker.")
}

impl Activity {
    fn label(&self, home: &Home, id: &str, known: &Known) -> String {
        if is_person(id) {
            return home.person(id);
        }
        if known.name.is_empty() {
            crate::mqtt::discovery::camera_label(id.split('.').nth(1).unwrap_or(id))
        } else {
            known.name.clone()
        }
    }

    pub fn apply(&mut self, home: &Home, event: &Value, now: u64) -> Option<String> {
        let followed = home.followed();
        let mut alarm = None;
        let added = event["a"].as_object().into_iter().flatten();
        let changed = event["c"].as_object().into_iter().flatten();
        let all = added.chain(changed.map(|(id, state)| (id, &state["+"])));
        for (id, state) in all {
            if !followed.contains(id) {
                continue;
            }
            let before = self.known.get(id).cloned();
            let mut known = before.clone().unwrap_or_default();
            known.take(&state["a"]);
            if let Some(value) = state["s"].as_str() {
                known.state = clean(value, MAX_STATE);
                if *id == home.alarm && is_known(&known.state) {
                    alarm = Some(known.state.clone());
                }
            }
            let at = state["lc"].as_f64().map_or(now, |at| (at as u64).min(now));
            let said = known.says(id, &known.state);
            let moved = before.is_some_and(|before| before.says(id, &before.state) != said);
            if moved {
                let what = self.label(home, id, &known);
                self.changes.push_back(Change {
                    id: id.clone(),
                    at,
                    what,
                    state: said,
                });
                if self.changes.len() > MAX_CHANGES {
                    self.changes.pop_front();
                }
            }
            self.known.insert(id.clone(), known);
        }
        for id in event["r"].as_array().into_iter().flatten() {
            if let Some(known) = id.as_str().and_then(|id| self.known.get_mut(id)) {
                known.state = "unavailable".into();
            }
        }
        alarm
    }

    pub fn is_up(&mut self, up: bool, now: u64) {
        if up && !self.connected {
            self.down_until = now;
        }
        self.connected = up;
    }

    pub fn missed(&self, from: u64) -> bool {
        !self.connected || self.down_until >= from
    }

    pub fn keep(&mut self, home: &Home) {
        let followed = home.followed();
        self.known.retain(|id, _| followed.contains(id));
        let mut changes = Vec::from(std::mem::take(&mut self.changes));
        home.keep(&mut changes);
        self.changes = changes.into();
    }

    pub fn since(&self, from: u64) -> Vec<Change> {
        let mut found: Vec<Change> = self
            .changes
            .iter()
            .filter(|change| change.at >= from)
            .cloned()
            .collect();
        found.sort_by_key(|change| change.at);
        found
    }

    pub fn evidence(&self, home: &Home, changes: &[Change]) -> Value {
        if !home.chosen() {
            return json!("The homeowner has not connected any sensors.");
        }
        let states: Vec<Value> = self
            .known
            .iter()
            .filter(|(id, _)| self.connected && home.followed().contains(id))
            .map(|(id, known)| {
                json!({
                    "sensor": self.label(home, id, known),
                    "state": known.says(id, &known.state),
                })
            })
            .collect();
        json!({
            "home_assistant": if self.connected {
                "connected"
            } else {
                "Not connected. Changes may be missing, and the sensors' states now are not known."
            },
            "changes": home.told(changes),
            "states_now": states,
        })
    }
}

pub fn told(changes: &[Change]) -> Vec<Value> {
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    let mut kept: Vec<&Change> = changes
        .iter()
        .rev()
        .filter(|change| {
            let count = seen.entry(&change.what).or_default();
            *count += 1;
            *count <= TOLD_EACH
        })
        .take(TOLD)
        .collect();
    kept.reverse();
    kept.into_iter()
        .map(|change| {
            json!({
                "at": local(change.at, "%H:%M:%S"),
                "sensor": change.what,
                "became": change.state,
            })
        })
        .collect()
}

pub fn remember(kept: &mut Vec<Change>, new: Vec<Change>) -> bool {
    let before = kept.len();
    for change in new {
        if kept.len() < MAX_CHANGES && !kept.contains(&change) {
            kept.push(change);
        }
    }
    kept.sort_by_key(|change| change.at);
    kept.len() != before
}

#[cfg(test)]
mod tests {
    use tokio::sync::mpsc::unbounded_channel;

    use super::*;
    use crate::security::testing::home_assistant;

    fn home(url: &str) -> Home {
        Home {
            url: url.into(),
            token: "good".into(),
            entities: vec![
                "binary_sensor.gate".into(),
                "person.kim".into(),
                "device_tracker.phone".into(),
            ],
            alarm: "alarm_control_panel.home".into(),
            cameras: vec!["gate".into()],
        }
    }

    fn input(url: &str, token: Option<&str>) -> HomeInput {
        HomeInput {
            url: url.into(),
            token: token.map(Into::into),
            entities: vec!["lock.shed".into()],
            alarm: "alarm_control_panel.home".into(),
            cameras: Vec::new(),
        }
    }

    #[test]
    fn a_saved_token_stays_with_its_address() {
        let mut home = Home::default();
        assert!(home.set(input("ftp://ha", Some("good"))).is_err());
        assert!(home.set(input("http://ha:8123", None)).is_err());
        home.set(input("http://ha:8123/", Some("good"))).unwrap();
        home.set(input("http://ha:8123", None)).unwrap();
        assert_eq!(
            (home.url.as_str(), &*home.token),
            ("http://ha:8123", "good")
        );
        assert!(home.has_alarm() && home.watches("any"));
        assert!(home.set(input("http://elsewhere:8123", None)).is_err());
        for wrong in ["shed", "lock.", "Lock.shed", "lock.a.b", "lock.shed "] {
            let mut bad = input("http://ha:8123", Some("good"));
            bad.entities = vec![wrong.into()];
            assert!(home.set(bad).is_err(), "{wrong}");
        }
        let mut lock = input("http://ha:8123", Some("good"));
        lock.alarm = "lock.shed".into();
        assert!(home.set(lock).is_err());
        home.set(input("", None)).unwrap();
        assert!(home == Home::default() && !home.chosen());
    }

    async fn first(home: Home) -> Vec<Heard> {
        let (sender, mut events) = unbounded_channel();
        let task = tokio::spawn(follow(home, move |heard| {
            let _ = sender.send(heard);
        }));
        let mut heard = Vec::new();
        while let Some(one) = timeout(ANSWER, events.recv()).await.unwrap() {
            let last = !matches!(one, Heard::Up);
            heard.push(one);
            if last {
                break;
            }
        }
        task.abort();
        heard
    }

    #[test]
    fn a_read_only_token_follows_only_the_chosen_entities() {
        tauri::async_runtime::block_on(async {
            let mut stand = home_assistant(true, json!({ "a": {} })).await;
            let heard = first(home(&stand.url)).await;
            assert!(matches!(heard[..], [Heard::Up, Heard::States(_)]));
            let mut asked = Vec::new();
            while let Ok(message) = stand.heard.try_recv() {
                asked.push(message);
            }
            let kinds: Vec<_> = asked.iter().map(|m| m["type"].as_str().unwrap()).collect();
            assert_eq!(kinds, ["auth", "call_service", "subscribe_entities"]);
            assert_eq!(asked[1]["service_data"]["entity_id"], PROBE);
            assert_eq!(asked[2]["entity_ids"], json!(home("").followed()));
            let listed = list(&home(&stand.url)).await.unwrap();
            let names: Vec<_> = listed.iter().map(|entity| entity.name.as_str()).collect();
            assert_eq!(names, ["binary_sensor.gate", "Shed"]);
        });
    }

    #[test]
    fn a_token_that_can_control_is_refused_before_anything_is_read() {
        tauri::async_runtime::block_on(async {
            let mut stand = home_assistant(false, json!({ "a": {} })).await;
            let heard = first(home(&stand.url)).await;
            assert!(matches!(&heard[..], [Heard::Down(why)] if why.contains("can control")));
            assert!(list(&home(&stand.url)).await.is_err());
            while let Ok(message) = stand.heard.try_recv() {
                assert!(["auth", "call_service"].contains(&message["type"].as_str().unwrap()));
            }
            let wrong = Home {
                token: "bad".into(),
                ..home(&stand.url)
            };
            let heard = first(wrong).await;
            assert!(matches!(&heard[..], [Heard::Down(why)] if why.contains("refused")));
            let heard = first(home("http://127.0.0.1:1")).await;
            assert!(matches!(&heard[..], [Heard::Down(why)] if why.contains("does not answer")));
        });
    }

    #[test]
    fn changes_are_told_without_anyone_s_name() {
        let home = home("http://ha");
        let mut activity = Activity::default();
        let alarm = activity.apply(
            &home,
            &json!({ "a": {
                "binary_sensor.gate": { "s": "off", "lc": 900.5, "a": {
                    "friendly_name": "Gate", "device_class": "door" } },
                "person.kim": { "s": "home", "a": { "friendly_name": "Kim" } },
                "device_tracker.phone": { "s": "home", "a": { "friendly_name": "Kim's phone" } },
                "alarm_control_panel.home": { "s": "armed_away", "a": {} },
                "lock.other": { "s": "locked", "a": {} },
            } }),
            1000,
        );
        assert_eq!(alarm.as_deref(), Some("armed_away"));
        assert!(activity.since(0).is_empty(), "nothing changed yet");
        let change = |id: &str, state: &str, at: u64| json!({ "c": { id: { "+": { "s": state, "lc": at } } } });
        activity.apply(&home, &change("binary_sensor.gate", "on", 1010), 1011);
        activity.apply(&home, &change("person.kim", "Kim's work", 1012), 1012);
        activity.apply(&home, &change("lock.other", "unlocked", 1012), 1012);
        let unknown = change("alarm_control_panel.home", "unavailable", 1013);
        assert_eq!(activity.apply(&home, &unknown, 1013), None);
        let told: Vec<_> = activity
            .since(1010)
            .into_iter()
            .map(|change| (change.at, change.what, change.state))
            .collect();
        let says = |at, what: &str, state: &str| (at, what.to_string(), state.to_string());
        assert_eq!(
            told,
            [
                says(1010, "Gate", "open"),
                says(1012, "Person or phone 1", "away"),
                says(1013, "Home", "unavailable"),
            ]
        );
        let evidence = activity.evidence(&home, &activity.since(0)).to_string();
        assert!(!evidence.contains("Kim") && evidence.contains("Not connected"));
        activity.connected = true;
        let evidence = activity.evidence(&home, &[]).to_string();
        assert!(!evidence.contains("Kim") && !evidence.contains("Other"));
        assert!(evidence.contains("\"state\":\"open\""));
    }

    #[test]
    fn only_entities_still_chosen_are_told() {
        let mut home = home("http://ha");
        home.entities = vec!["person.kim".into(), "person.sam".into(), "lock.shed".into()];
        let mut activity = Activity::default();
        activity.apply(
            &home,
            &json!({ "a": {
                "person.kim": { "s": "home" }, "person.sam": { "s": "home" },
                "lock.shed": { "s": "locked" },
            } }),
            1000,
        );
        activity.apply(
            &home,
            &json!({ "c": {
                "person.kim": { "+": { "s": "away" } }, "person.sam": { "+": { "s": "away" } },
                "lock.shed": { "+": { "s": "unlocked" } },
            } }),
            1010,
        );
        let before = activity.since(0);
        assert_eq!(before.len(), 3);
        home.entities = vec!["person.sam".into()];
        assert_eq!(home.told(&before).len(), 1);
        activity.keep(&home);
        let kept = activity.since(0);
        assert_eq!(
            (kept.len(), kept[0].what.as_str()),
            (1, "Person or phone 1")
        );
        activity.connected = true;
        let evidence = activity.evidence(&home, &before).to_string();
        assert!(!evidence.contains("Shed") && !evidence.contains("phone 2"));
        activity.is_up(false, 1020);
        assert!(activity.missed(1500));
        activity.is_up(true, 1030);
        assert!(activity.missed(1030) && !activity.missed(1031));
    }

    #[test]
    fn armed_means_any_armed_state_pending_or_triggered() {
        for state in ["armed_home", "armed_custom_bypass", "pending", "triggered"] {
            assert!(is_armed(state), "{state}");
        }
        for state in ["arming", "disarmed", "disarming", "unknown"] {
            assert!(!is_armed(state), "{state}");
        }
    }
}
