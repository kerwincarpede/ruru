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

use super::{AlarmSensor, HomeEntity, HomeInput, assess::local};
use crate::settings::normalise_frigate_url;

pub const BEFORE: u64 = 10 * 60;
pub const MAX_ENTITIES: usize = 200;
const ANSWER: Duration = Duration::from_secs(10);
const PING: Duration = Duration::from_secs(20);
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const MAX_LISTED: usize = 5000;
const MAX_CHANGES: usize = 2000;
const TOLD: usize = 80;
const TOLD_EACH: usize = 12;
const MAX_STATE: usize = 64;
const MAX_NAME: usize = 80;
const MAX_SENSORS: usize = 8;
const SECOND: u64 = 1_000_000;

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

fn is_mode(state: &str) -> bool {
    state == "disarmed" || state.starts_with("armed")
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Cause {
    pub sensors: Vec<AlarmSensor>,
    pub mode: Option<String>,
    since: u64,
    context: String,
    open: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Panel {
    pub state: String,
    found: Cause,
    gap: bool,
    unprompted: bool,
}

impl Panel {
    pub fn cause(&self, memory: &Memory) -> Cause {
        let pending = memory.pending.as_ref();
        let before = pending.filter(|pending| self.follows(pending));
        let mut cause = self.found.clone();
        if let Some(before) = before
            && cause.sensors.is_empty()
        {
            cause.sensors.clone_from(&before.sensors);
        }
        cause.mode = match (before, pending) {
            (Some(before), _) => before.mode.clone(),
            (None, _) if self.gap => None,
            (None, Some(pending)) => pending.mode.clone(),
            (None, None) => memory.alarm.clone().filter(|state| is_mode(state)),
        };
        cause
    }

    fn follows(&self, pending: &Cause) -> bool {
        let now = &self.found;
        if !now.context.is_empty() && now.context == pending.context {
            return true;
        }
        if self.state == "pending" {
            return now.since == pending.since;
        }
        let same_sensors = !now.open.is_empty()
            && now.open == pending.open
            && now.since.saturating_sub(pending.since) <= BEFORE * SECOND;
        self.unprompted && (!self.gap || same_sensors)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Memory {
    pub alarm: Option<String>,
    pub own: bool,
    pub confirmed: Option<u64>,
    pub ai_down: bool,
    pub armed_since: Option<u64>,
    pub pending: Option<Cause>,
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
    SignIn(String),
    Other(String),
}

impl Lost {
    fn why(self) -> String {
        match self {
            Self::SignIn(why) | Self::Other(why) => why,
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
        Some("auth_ok") => Ok(session),
        Some("auth_invalid") => Err(Lost::SignIn(
            "Home Assistant refused the token. Enter another one.".into(),
        )),
        _ => Err(other("it gave an unexpected answer.")),
    }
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
struct Context {
    id: String,
    parent: String,
    user: String,
}

impl Context {
    fn take(&mut self, given: &Value) {
        if let Some(id) = given.as_str() {
            self.id = clean(id, MAX_STATE);
        }
        for (field, name) in [
            (&mut self.id, "id"),
            (&mut self.parent, "parent_id"),
            (&mut self.user, "user_id"),
        ] {
            if let Some(value) = given.get(name) {
                *field = clean(value.as_str().unwrap_or_default(), MAX_STATE);
            }
        }
    }
}

fn open_sensors(given: &Value) -> Vec<String> {
    let ids = given.as_object().into_iter().flatten().map(|(id, _)| id);
    ids.filter(|id| valid_entity(id))
        .take(MAX_ENTITIES)
        .cloned()
        .collect()
}

fn micros(at: &Value) -> Option<u64> {
    at.as_f64().map(|at| (at * SECOND as f64) as u64)
}

#[derive(Debug, Clone, Default)]
struct Known {
    state: String,
    name: String,
    class: String,
    unit: String,
    context: Context,
    open: Vec<String>,
}

impl Known {
    fn follow(&mut self, state: &Value, removed: &Value, whole: bool) {
        let gone = removed["a"].as_array();
        if whole {
            self.context = Context::default();
        }
        if whole || gone.is_some_and(|names| names.iter().any(|name| name == "open_sensors")) {
            self.open.clear();
        }
        self.context.take(&state["c"]);
        if let Some(open) = state["a"].get("open_sensors") {
            self.open = open_sensors(open);
        }
    }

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

#[derive(Debug)]
struct Write {
    context: String,
    id: String,
    at: u64,
}

#[derive(Debug, Default)]
pub struct Activity {
    pub connected: bool,
    known: BTreeMap<String, Known>,
    changes: VecDeque<Change>,
    writes: VecDeque<Write>,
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

    fn sensor(&self, home: &Home, id: &str, at: u64, now: u64) -> AlarmSensor {
        let unknown = Known::default();
        let name = if is_person(id) && !home.entities.iter().any(|chosen| chosen == id) {
            "Person or phone".into()
        } else {
            self.label(home, id, self.known.get(id).unwrap_or(&unknown))
        };
        AlarmSensor {
            name: clean(&name, MAX_NAME),
            at: (at / SECOND).min(now),
        }
    }

    fn started(&self, context: &str, since: u64) -> Option<&Write> {
        self.writes
            .iter()
            .filter(|write| write.context == context)
            .filter(|write| since.saturating_sub(write.at) <= BEFORE * SECOND)
            .min_by_key(|write| write.at)
    }

    fn panel(&self, home: &Home, before: &Known, whole: bool, since: u64, now: u64) -> Panel {
        let panel = &self.known[&home.alarm];
        let context = &panel.context;
        let gap = whole || !is_known(&before.state);
        let unprompted =
            !context.id.is_empty() && context.parent.is_empty() && context.user.is_empty();
        let sensors = if !context.parent.is_empty() && context.id != before.context.id {
            let write = self.started(&context.parent, since);
            let sensor = write.map(|write| self.sensor(home, &write.id, write.at, now));
            sensor.into_iter().collect()
        } else if unprompted && !gap {
            let new = panel.open.iter().filter(|id| !before.open.contains(id));
            new.take(MAX_SENSORS)
                .map(|id| self.sensor(home, id, since, now))
                .collect()
        } else {
            Vec::new()
        };
        Panel {
            state: panel.state.clone(),
            found: Cause {
                sensors,
                mode: None,
                since,
                context: context.id.clone(),
                open: panel.open.clone(),
            },
            gap,
            unprompted,
        }
    }

    pub fn apply(&mut self, home: &Home, event: &Value, now: u64) -> Option<Panel> {
        let followed = home.followed();
        let mut alarm = None;
        let nothing = Value::Null;
        let added = event["a"].as_object().into_iter().flatten();
        let changed = event["c"].as_object().into_iter().flatten();
        let all = added
            .map(|(id, state)| (id, state, &nothing, true))
            .chain(changed.map(|(id, state)| (id, &state["+"], &state["-"], false)));
        for (id, state, removed, whole) in all {
            if !followed.contains(id) {
                continue;
            }
            let before = self.known.get(id).cloned();
            let mut known = before.clone().unwrap_or_default();
            known.take(&state["a"]);
            known.follow(state, removed, whole);
            let written = micros(&state["lu"]).or(micros(&state["lc"]));
            if *id != home.alarm
                && !known.context.id.is_empty()
                && before.as_ref().map(|before| &before.context.id) != Some(&known.context.id)
            {
                self.writes.push_back(Write {
                    context: known.context.id.clone(),
                    id: id.clone(),
                    at: written.unwrap_or(now * SECOND),
                });
                if self.writes.len() > MAX_CHANGES {
                    self.writes.pop_front();
                }
            }
            if let Some(value) = state["s"].as_str() {
                known.state = clean(value, MAX_STATE);
                if *id == home.alarm && is_known(&known.state) {
                    let since = micros(&state["lc"]).unwrap_or(now * SECOND);
                    alarm = Some((before.clone().unwrap_or_default(), whole, since));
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
        alarm.map(|(before, whole, since)| self.panel(home, &before, whole, since, now))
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
        self.writes.retain(|write| followed.contains(&write.id));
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
    use crate::security::testing::{By, House, after, by, home_assistant};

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
    fn a_token_follows_only_the_chosen_entities_and_calls_no_action() {
        tauri::async_runtime::block_on(async {
            let mut stand = home_assistant(json!({ "a": {} })).await;
            let heard = first(home(&stand.url)).await;
            assert!(matches!(heard[..], [Heard::Up, Heard::States(_)]));
            let mut asked = Vec::new();
            while let Ok(message) = stand.heard.try_recv() {
                asked.push(message);
            }
            let kinds: Vec<_> = asked.iter().map(|m| m["type"].as_str().unwrap()).collect();
            assert_eq!(kinds, ["auth", "subscribe_entities"]);
            assert_eq!(asked[1]["entity_ids"], json!(home("").followed()));
            let listed = list(&home(&stand.url)).await.unwrap();
            let names: Vec<_> = listed.iter().map(|entity| entity.name.as_str()).collect();
            assert_eq!(names, ["binary_sensor.gate", "Shed"]);
        });
    }

    #[test]
    fn a_refused_token_and_a_silent_address_say_what_is_wrong() {
        tauri::async_runtime::block_on(async {
            let stand = home_assistant(json!({ "a": {} })).await;
            let wrong = Home {
                token: "bad".into(),
                ..home(&stand.url)
            };
            assert!(list(&wrong).await.is_err());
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
        assert_eq!(alarm.unwrap().state, "armed_away");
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

    const PANEL: &str = "alarm_control_panel.home";
    const BEAM: &str = "binary_sensor.gate";
    const DOOR: &str = "binary_sensor.driveway_person_occupancy";

    struct Alarm {
        home: Home,
        house: House,
        activity: Activity,
        memory: Memory,
    }

    impl Alarm {
        fn armed(open: Value) -> Self {
            let mut alarm = Self {
                home: home("http://ha"),
                house: House::default(),
                activity: Activity::default(),
                memory: Memory::default(),
            };
            alarm.house.write(
                BEAM,
                "off",
                json!({ "friendly_name": "Main gate beam" }),
                by("b0"),
                900.0,
            );
            alarm.house.write(DOOR, "off", json!({}), by("d0"), 900.0);
            alarm.house.write(
                "person.kim",
                "home",
                json!({ "friendly_name": "Kim" }),
                by("k0"),
                900.0,
            );
            let armed = By {
                user: Some("me"),
                ..by("arm")
            };
            alarm.house.write(
                PANEL,
                "armed_away",
                json!({ "open_sensors": open }),
                armed,
                950.0,
            );
            alarm.connect();
            alarm
        }

        fn hear(&mut self, event: &Value) -> Option<Cause> {
            let panel = self.activity.apply(&self.home, event, 2000)?;
            let cause = panel.cause(&self.memory);
            self.memory.pending = (panel.state == "pending").then(|| cause.clone());
            self.memory.alarm = Some(panel.state);
            Some(cause)
        }

        fn connect(&mut self) -> Option<Cause> {
            self.hear(&self.house.all())
        }

        fn write(&mut self, id: &str, state: &str, by: By, at: f64) {
            let named = if id == BEAM {
                json!({ "friendly_name": "Main gate beam" })
            } else {
                json!({})
            };
            let event = self.house.write(id, state, named, by, at);
            self.hear(&event);
        }

        fn panel(&mut self, state: &str, open: Value, by: By, at: f64) -> Cause {
            let event = self
                .house
                .write(PANEL, state, json!({ "open_sensors": open }), by, at);
            self.hear(&event).unwrap()
        }

        fn restart(&mut self) {
            let saved = serde_json::to_string(&self.memory).unwrap();
            self.memory = serde_json::from_str(&saved).unwrap();
            self.activity = Activity::default();
        }
    }

    fn told_of(cause: &Cause) -> Vec<(&str, u64)> {
        let sensors = cause.sensors.iter();
        sensors
            .map(|sensor| (sensor.name.as_str(), sensor.at))
            .collect()
    }

    fn open(ids: &[&str]) -> Value {
        ids.iter()
            .map(|id| (id.to_string(), json!("open")))
            .collect::<serde_json::Map<_, _>>()
            .into()
    }

    #[test]
    fn an_automation_s_alarm_is_traced_to_the_sensor_that_started_it() {
        let mut alarm = Alarm::armed(json!(null));
        alarm.write(BEAM, "on", by("b1"), 1000.4);
        let cause = alarm.panel("triggered", json!(null), after("p1", "b1"), 1000.5);
        assert_eq!(told_of(&cause), [("Main gate beam", 1000)]);
        assert_eq!(cause.mode.as_deref(), Some("armed_away"));

        let mut alarm = Alarm::armed(json!(null));
        alarm.panel("disarmed", json!(null), by("off"), 960.0);
        alarm.write(BEAM, "on", by("b1"), 1000.0);
        alarm.write(BEAM, "off", by("b2"), 1000.3);
        let cause = alarm.panel("triggered", json!(null), after("p1", "b1"), 1000.5);
        assert_eq!(told_of(&cause), [("Main gate beam", 1000)], "it moved on");
        assert_eq!(cause.mode.as_deref(), Some("disarmed"));
    }

    #[test]
    fn a_context_that_comes_in_part_keeps_the_rest() {
        let mut alarm = Alarm::armed(json!(null));
        alarm.write(BEAM, "on", by("b1"), 1000.0);
        alarm.panel("triggered", json!(null), after("p1", "b1"), 1000.5);
        alarm.panel("armed_away", json!(null), after("p2", "b1"), 1100.0);
        let event = alarm.house.write(
            PANEL,
            "triggered",
            json!({ "open_sensors": null }),
            after("p3", "b1"),
            1100.5,
        );
        assert_eq!(event["c"][PANEL]["+"]["c"], "p3", "only the id is sent");
        assert_eq!(
            told_of(&alarm.hear(&event).unwrap()),
            [("Main gate beam", 1000)]
        );

        let event = alarm.house.write(
            PANEL,
            "armed_away",
            json!({ "open_sensors": null }),
            by("p4"),
            1200.0,
        );
        assert_eq!(event["c"][PANEL]["+"]["c"]["parent_id"], Value::Null);
        alarm.hear(&event);
        let cause = alarm.panel("triggered", json!(null), by("p5"), 1200.5);
        assert!(cause.sensors.is_empty(), "the parent is gone");
    }

    #[test]
    fn a_plain_context_in_a_first_message_has_no_parent() {
        let mut alarm = Alarm::armed(json!(null));
        alarm.write(BEAM, "on", by("b1"), 1000.0);
        alarm.panel("triggered", json!(null), after("p1", "b1"), 1000.5);
        alarm.panel("armed_away", json!(null), after("p2", "b1"), 1001.0);
        alarm
            .house
            .write(PANEL, "triggered", json!({}), by("p3"), 1002.0);
        assert!(alarm.connect().unwrap().sensors.is_empty());
    }

    #[test]
    fn alarmo_s_own_sensor_is_named_even_when_it_is_not_chosen() {
        let mut alarm = Alarm::armed(json!(null));
        let cause = alarm.panel(
            "triggered",
            open(&[DOOR, BEAM, "group", "../x"]),
            by("p1"),
            1000.5,
        );
        assert_eq!(
            told_of(&cause),
            [
                ("Driveway person occupancy", 1000),
                ("Main gate beam", 1000)
            ]
        );

        let mut alarm = Alarm::armed(json!(null));
        let ids: Vec<_> = (0..20).map(|n| format!("binary_sensor.s{n:02}")).collect();
        let ids: Vec<_> = ids.iter().map(String::as_str).collect();
        let cause = alarm.panel("triggered", open(&ids), by("p1"), 1000.5);
        assert_eq!(cause.sensors.len(), MAX_SENSORS);
    }

    #[test]
    fn a_sensor_left_open_when_arming_is_not_blamed() {
        for (before, then, named) in [
            (open(&[BEAM]), open(&[BEAM]), vec![]),
            (open(&[BEAM, DOOR]), open(&[BEAM]), vec![]),
            (
                open(&[BEAM]),
                open(&[DOOR]),
                vec![("Driveway person occupancy", 1000)],
            ),
            (
                open(&[BEAM]),
                open(&[BEAM, DOOR]),
                vec![("Driveway person occupancy", 1000)],
            ),
            (open(&[BEAM]), json!(null), vec![]),
        ] {
            let mut alarm = Alarm::armed(before);
            let cause = alarm.panel("triggered", then.clone(), by("p1"), 1000.0);
            assert_eq!(told_of(&cause), named, "{then}");
        }
    }

    #[test]
    fn an_entry_delay_keeps_the_sensor_also_through_a_restart() {
        for restart in [None, Some("pending"), Some("triggered")] {
            let mut alarm = Alarm::armed(json!(null));
            alarm.panel("pending", open(&[DOOR]), by("p1"), 1000.0);
            if restart.is_some() {
                alarm.restart();
            }
            if restart == Some("pending") {
                alarm.connect();
            }
            let event = alarm.house.write(
                PANEL,
                "triggered",
                json!({ "open_sensors": open(&[DOOR]) }),
                by("p2"),
                1030.0,
            );
            let cause = if restart == Some("triggered") {
                alarm.connect()
            } else {
                alarm.hear(&event)
            };
            let cause = cause.unwrap();
            assert_eq!(
                told_of(&cause),
                [("Driveway person occupancy", 1000)],
                "{restart:?}"
            );
            assert_eq!(cause.mode.as_deref(), Some("armed_away"));
        }
        let mut alarm = Alarm::armed(json!(null));
        alarm.write(BEAM, "on", by("b1"), 1000.0);
        alarm.panel("pending", json!(null), after("p1", "b1"), 1000.1);
        alarm.restart();
        alarm.connect();
        let cause = alarm.panel("triggered", json!(null), by("p2"), 1030.0);
        assert_eq!(told_of(&cause), [("Main gate beam", 1000)]);
    }

    #[test]
    fn an_entry_delay_seen_before_a_gap_is_not_mixed_up_with_a_later_one() {
        let missed = |then: Value, at: f64, back: &str| {
            let mut alarm = Alarm::armed(json!(null));
            alarm.panel("pending", open(&[DOOR]), by("p1"), 1000.0);
            let mut quietly = |state, open: Value, by, at| {
                alarm
                    .house
                    .write(PANEL, state, json!({ "open_sensors": open }), by, at);
            };
            quietly("disarmed", json!(null), by("p2"), 1010.0);
            quietly("armed_home", json!(null), by("p3"), 1020.0);
            quietly(back, then, by("p4"), at);
            let cause = alarm.connect().unwrap();
            assert_eq!(cause.mode, None, "it was not seen being armed");
            cause.sensors.len()
        };
        assert_eq!(missed(open(&[BEAM]), 1100.0, "triggered"), 0);
        assert_eq!(missed(json!(null), 1100.0, "triggered"), 0);
        assert_eq!(missed(open(&[DOOR]), 1900.0, "triggered"), 0);
        assert_eq!(missed(open(&[BEAM]), 1100.0, "pending"), 0);
    }

    #[test]
    fn someone_else_ending_an_entry_delay_is_not_put_on_the_sensor() {
        let mut alarm = Alarm::armed(json!(null));
        alarm.panel("pending", open(&[DOOR]), by("p1"), 1000.0);
        let panic = By {
            user: Some("me"),
            ..by("p2")
        };
        let cause = alarm.panel("triggered", open(&[DOOR]), panic, 1010.0);
        assert!(cause.sensors.is_empty());
        assert_eq!(cause.mode.as_deref(), Some("armed_away"));
    }

    #[test]
    fn a_group_that_copies_its_member_is_not_the_cause() {
        let mut alarm = Alarm::armed(json!(null));
        alarm
            .home
            .entities
            .insert(0, "binary_sensor.all_beams".into());
        alarm
            .house
            .write("binary_sensor.all_beams", "off", json!({}), by("g0"), 900.0);
        alarm.connect();
        alarm.write("binary_sensor.all_beams", "on", by("b1"), 1000.2);
        alarm.write(BEAM, "on", by("b1"), 1000.1);
        let cause = alarm.panel("triggered", json!(null), after("p1", "b1"), 1000.5);
        assert_eq!(told_of(&cause), [("Main gate beam", 1000)]);
    }

    #[test]
    fn what_cannot_be_traced_is_not_guessed() {
        let by_hand = By {
            user: Some("me"),
            ..by("p1")
        };
        for (how, by_whom, open_now) in [
            (
                "a sensor that is not chosen",
                after("p1", "x1"),
                json!(null),
            ),
            ("by hand or Node-RED", by_hand.clone(), json!(null)),
            ("by hand, with a sensor open", by_hand, open(&[DOOR])),
            ("on a timer", by("p1"), json!(null)),
            ("a second automation", after("p1", "a1"), json!(null)),
            (
                "a sensor open while an automation runs",
                after("p1", "x1"),
                open(&[DOOR]),
            ),
        ] {
            let mut alarm = Alarm::armed(json!(null));
            alarm.write("lock.other", "unlocked", by("x1"), 1000.0);
            alarm.write(BEAM, "on", by("b1"), 1000.0);
            let cause = alarm.panel("triggered", open_now, by_whom, 1000.5);
            assert!(cause.sensors.is_empty(), "{how}");
        }
        let mut alarm = Alarm::armed(json!(null));
        alarm.write(BEAM, "on", by("b1"), 1000.0);
        let cause = alarm.panel("triggered", json!(null), after("p1", "b1"), 1601.0);
        assert!(cause.sensors.is_empty(), "too long ago");
    }

    #[test]
    fn arming_through_an_automation_does_not_blame_what_started_it() {
        let mut alarm = Alarm::armed(json!(null));
        alarm.write(BEAM, "on", by("b1"), 1000.0);
        alarm.panel("armed_home", json!(null), after("p1", "b1"), 1000.5);
        let cause = alarm.panel("triggered", open(&[DOOR]), after("p1", "b1"), 1002.0);
        assert!(cause.sensors.is_empty(), "the old context is still on it");
        assert_eq!(cause.mode.as_deref(), Some("armed_home"));
    }

    #[test]
    fn after_a_lost_connection_only_what_still_matches_is_named() {
        for (still, named) in [(true, vec![("Main gate beam", 1000)]), (false, vec![])] {
            let mut alarm = Alarm::armed(json!(null));
            let chosen = json!({ "friendly_name": "Main gate beam" });
            alarm
                .house
                .write(BEAM, "on", chosen.clone(), by("b1"), 1000.0);
            alarm
                .house
                .write(PANEL, "triggered", json!({}), after("p1", "b1"), 1000.5);
            if !still {
                alarm.house.write(BEAM, "off", chosen, by("b2"), 1001.0);
            }
            assert_eq!(told_of(&alarm.connect().unwrap()), named);
        }
        let mut alarm = Alarm::armed(json!(null));
        alarm.house.write(
            PANEL,
            "triggered",
            json!({ "open_sensors": open(&[DOOR]) }),
            by("p1"),
            1000.0,
        );
        assert!(
            alarm.connect().unwrap().sensors.is_empty(),
            "it did not see it change"
        );
    }

    #[test]
    fn a_panel_that_comes_back_does_not_name_what_it_had() {
        let mut alarm = Alarm::armed(json!(null));
        let gone = alarm
            .house
            .write(PANEL, "unavailable", json!({}), by("u1"), 1000.0);
        assert!(alarm.hear(&gone).is_none());
        let cause = alarm.panel("triggered", open(&[DOOR]), by("p1"), 1010.0);
        assert!(cause.sensors.is_empty() && cause.mode.is_none());
    }

    #[test]
    fn a_name_from_outside_is_cut_and_nobody_is_named() {
        let mut alarm = Alarm::armed(json!(null));
        let hostile = format!("Beam\n\u{7}{}", "x".repeat(500));
        let event = alarm.house.write(
            BEAM,
            "on",
            json!({ "friendly_name": hostile }),
            by("b1"),
            1000.0,
        );
        alarm.hear(&event);
        let cause = alarm.panel("triggered", json!(null), after("p1", "b1"), 1000.5);
        let name = &cause.sensors[0].name;
        assert!(name.starts_with("Beamxx") && name.chars().count() == MAX_NAME);

        for (id, named) in [
            ("person.kim", "Person or phone 1"),
            ("person.sam", "Person or phone"),
        ] {
            let mut alarm = Alarm::armed(json!(null));
            let cause = alarm.panel("triggered", open(&[id]), by("p1"), 1000.0);
            assert_eq!(told_of(&cause), [(named, 1000)]);
        }
    }

    #[test]
    fn a_memory_from_before_loads() {
        let old = json!({ "alarm": "pending", "own": true, "confirmed": 5, "ai_down": false, "armed_since": 4 });
        let memory: Memory = serde_json::from_value(old).unwrap();
        assert!(memory.own && memory.pending.is_none());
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
