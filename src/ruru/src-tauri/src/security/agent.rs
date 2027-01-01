use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    sync::Arc,
    time::Duration,
};

use rumqttc::{
    AsyncClient, Event as MqttEvent, LastWill, Outgoing as Sent, Packet, Publish, QoS,
    SubscribeFilter, SubscribeReasonCode,
};
use serde_json::json;
use tauri::async_runtime::{self, JoinHandle};
use tokio::{
    signal::unix::{SignalKind, signal},
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::Instant,
};

use super::{
    Assessment, Video, What, assess,
    brief::{self, Brief},
    checks::{CONFIRMED_FOR, Check, Checks, Package, RECENT, Subject, matters},
    config::{Config, Connection, Controls, Files},
    down::{Down, Trouble},
    footage::{self, Ask, Reels, Work},
    frigate::{self, Layout, MAX_STILL, PastReview, ReviewEvent, Severity, StillError, Track},
    gotify,
    home::{self, Absence, Activity, Cause, Heard, Memory, Panel},
    incident::{Alarm, Assessed, Delivery, Engine, Response, Shot, Still},
    links,
    live::Live,
    now,
    package::{Seen, Taker},
    render,
    report::{self, Channel, Draft, Progress, Report, Written},
    reporter::Reporter,
    setup,
    store::Store,
    wire::{self, Input, Request, Wire},
};
use crate::{
    mqtt::{client, discovery::Message, topics::Topics},
    people::{Gotify, Person, link_code},
};

const QOS: QoS = QoS::AtLeastOnce;
const MAX_INCOMING: usize = 1024 * 1024;
const QUEUE: usize = 128;
const LAYOUT_EVERY: Duration = Duration::from_secs(10 * 60);
const LAYOUT_RETRY: Duration = Duration::from_secs(30);
const REVIEW_SILENCE: u64 = 60;
const OVERLAPPING: usize = 20;
const RECENT_LIFE: u64 = 60;
const STOP_WAIT: Duration = Duration::from_secs(11);
const RESTART: i32 = 75;
const FILM_AGAIN: u64 = 60 * 60;
const KEPT: u64 = 24 * 60 * 60;
const MOST_FOOTAGE: u64 = 20 * 1024 * 1024 * 1024;

const ALARM_CHECKS: usize = 3;
const ALARM_LOST: u64 = 3 * 60;
const CAUGHT_UP: u64 = 120;
const CATCH_UP_RETRY: Duration = Duration::from_secs(2);
const CATCH_UP_RETRY_MOST: Duration = Duration::from_secs(30);
const CATCH_UP_QUIET_TRIES: u32 = 3;
const LOOK_AGAIN: Duration = Duration::from_secs(5);
const LATE: u64 = 3;
const MOMENTS: usize = 3;
const OWN_PICTURES: usize = 2;

pub enum Event {
    Home(u64, Heard),
    Packed(u64, usize),
    Up(u64, AsyncClient),
    Down(u64, Option<String>),
    Acked(u64),
    Heard(u64, Publish),
    Shot(u64, Result<Vec<u8>, StillError>),
    Delivered(String, Result<(), String>),
    Checked(u64, Box<Checked>),
    Layout(u64, Result<Layout, String>),
    Review(String, bool),
    GoingOn(u64, Result<GoingOn, String>),
    History(String, Result<Vec<PastReview>, String>, Vec<Track>),
    Drafted(u64, Progress),
    Written(u64, Box<Written>),
    Reported(String, Result<(), String>),
    Mailed(Result<(), String>),
    Filmed(u64, footage::Done),
}

#[derive(Debug)]
pub struct Checked {
    result: Result<Assessed, Failure>,
    package: Option<Arc<Package>>,
}

#[derive(Debug, PartialEq, Eq)]
enum Failure {
    Ai(String),
    Limit(String),
    Pictures(String),
    Storage(String),
}

struct HomeLink {
    generation: u64,
    task: JoinHandle<()>,
}

impl Drop for HomeLink {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Threatened {
    until: u64,
    attributes: serde_json::Value,
}

struct Link {
    generation: u64,
    connection: Connection,
    wire: Wire,
    client: Option<AsyncClient>,
    unacked: usize,
    closing: bool,
    forgetting: bool,
    task: JoinHandle<()>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Fetch {
    sequence: u64,
    incident: String,
    shot: Shot,
    task: JoinHandle<()>,
}

struct Asking {
    sequence: u64,
    incident: String,
    pictures: usize,
    what: What,
    check: Option<Check>,
    task: JoinHandle<()>,
}

struct Filming {
    sequence: u64,
    incident: String,
    ask: Option<Ask>,
    task: JoinHandle<()>,
}

pub struct GoingOn {
    alerts: Vec<ReviewEvent>,
    left: BTreeSet<String>,
    unsure: Option<String>,
}

#[derive(Default)]
struct CatchUp {
    due: Option<Instant>,
    failed: u32,
    again: bool,
    asking: Option<(u64, JoinHandle<()>)>,
}

impl Drop for CatchUp {
    fn drop(&mut self) {
        if let Some((_, task)) = &self.asking {
            task.abort();
        }
    }
}

impl CatchUp {
    fn now() -> Self {
        Self {
            due: Some(Instant::now()),
            failed: 0,
            again: false,
            asking: None,
        }
    }
}

struct Agent {
    files: Files,
    config: Config,
    controls: Controls,
    people: Vec<Person>,
    people_known: bool,
    engine: Engine,
    store: Store,
    http: reqwest::Client,
    gotify_http: reqwest::Client,
    events: UnboundedSender<Event>,
    layout: Option<Layout>,
    layout_due: Instant,
    layout_busy: bool,
    link: Option<Link>,
    generation: u64,
    fetch: Option<Fetch>,
    sending: BTreeMap<String, (String, usize)>,
    asking: Vec<Asking>,
    checks: Checks,
    home: Option<HomeLink>,
    activity: Activity,
    memory: Memory,
    alarm_lost: Option<u64>,
    threatened: Option<Threatened>,
    checking: bool,
    catch_up: CatchUp,
    reporter: Reporter,
    gathering: bool,
    writing: Option<Asking>,
    draft: Option<(String, Draft)>,
    unchecked: Option<Box<Written>>,
    reporting: BTreeMap<String, String>,
    mailing: Option<String>,
    showing: Option<(String, usize)>,
    repicture: bool,
    linked: Option<Connection>,
    picture: Option<Vec<u8>>,
    published: BTreeMap<String, String>,
    faults: BTreeMap<&'static str, String>,
    gotify_faults: BTreeMap<String, String>,
    index: links::Index,
    links: Option<(String, JoinHandle<()>)>,
    links_retry: Instant,
    next_prune: u64,
    status: Option<Status>,
    live: Live,
    saved: bool,
    reels: Reels,
    filming: Option<Filming>,
    unfilmed: Option<String>,
    videos: BTreeMap<String, (Option<Video>, u64)>,
}

type Status = (bool, Option<String>, BTreeMap<String, String>);

async fn connect(
    generation: u64,
    connection: Connection,
    id: String,
    availability: String,
    subscriptions: Vec<String>,
    frigate_status: String,
    events: UnboundedSender<Event>,
) {
    let mut attempt = 0;
    let broker = connection.broker();
    loop {
        let will = LastWill::new(&availability, "offline", QOS, true);
        let error = match client::options(&broker, &id, Some(will)) {
            Err(err) => err.to_string(),
            Ok(mut options) => {
                options.set_max_packet_size(MAX_INCOMING, MAX_STILL + 4096);
                let (client, mut polled) = AsyncClient::new(options, QUEUE);
                let filters = subscriptions
                    .iter()
                    .chain([&frigate_status])
                    .map(|topic| SubscribeFilter::new(topic.clone(), QOS));
                let _ = client.try_subscribe_many(filters);
                let deadline = Instant::now() + client::CONNECT_TIMEOUT;
                let mut up = false;
                loop {
                    let event = if up {
                        polled.poll().await
                    } else {
                        match tokio::time::timeout_at(deadline, polled.poll()).await {
                            Ok(event) => event,
                            Err(_) => {
                                break format!(
                                    "The broker at {} did not answer.",
                                    broker.address()
                                );
                            }
                        }
                    };
                    match event {
                        Ok(MqttEvent::Incoming(Packet::SubAck(ack))) => {
                            let refused = ack
                                .return_codes
                                .iter()
                                .position(|code| *code == SubscribeReasonCode::Failure);
                            if refused == Some(subscriptions.len()) {
                                eprintln!(
                                    "Ruru security agent: the broker does not let it read {frigate_status}."
                                );
                            } else if refused.is_some() {
                                break "The broker does not let the security agent read its topics. Check its broker permissions.".into();
                            }
                            up = true;
                            attempt = 0;
                            let _ = events.send(Event::Up(generation, client.clone()));
                        }
                        Ok(MqttEvent::Incoming(Packet::Publish(publish))) => {
                            let _ = events.send(Event::Heard(generation, publish));
                        }
                        Ok(MqttEvent::Incoming(Packet::PubAck(_))) => {
                            let _ = events.send(Event::Acked(generation));
                        }
                        Ok(MqttEvent::Outgoing(Sent::Disconnect)) => {
                            let _ = tokio::time::timeout(Duration::from_secs(1), async {
                                while polled.poll().await.is_ok() {}
                            })
                            .await;
                            let _ = events.send(Event::Down(generation, None));
                            return;
                        }
                        Ok(_) => {}
                        Err(err) => break client::describe(&broker, &err).to_string(),
                    }
                }
            }
        };
        let _ = events.send(Event::Down(generation, Some(error)));
        tokio::time::sleep(client::backoff(attempt)).await;
        attempt = attempt.saturating_add(1);
    }
}

impl Link {
    fn publish(&mut self, topic: String, retain: bool, payload: impl Into<Vec<u8>>) -> bool {
        let sent = self
            .client
            .as_ref()
            .is_some_and(|client| client.try_publish(topic, QOS, retain, payload).is_ok());
        self.unacked += usize::from(sent);
        sent
    }

    fn finish(&mut self) {
        if self.closing
            && self.unacked == 0
            && let Some(client) = &self.client
        {
            let _ = client.try_disconnect();
        }
    }
}

impl Agent {
    fn open(files: Files, events: UnboundedSender<Event>) -> Result<Self, String> {
        let config = files.config()?;
        let controls = files.controls().unwrap_or_default();
        let people = files.people(&config);
        let people_known = people.is_ok();
        let people = people.unwrap_or_default();
        let store = Store::open(files.incidents())
            .map_err(|err| format!("Could not open the saved incidents: {err}"))?;
        let started = now();
        store
            .prune(started, config.reports.keep_days, None)
            .and_then(|()| Ok((store.load_all()?, store.reports()?)))
            .map(|(saved, mut reports)| {
                let index = links::Index::default();
                for incident in &saved {
                    let asked = incident.assessments.iter().flat_map(|a| &a.stills);
                    for still in incident.stills.iter().chain(asked) {
                        let path = store.still_path(&incident.id, &still.token);
                        index.add(still.token.clone(), path, still.saved);
                    }
                }
                for report in &reports {
                    for still in &report.stills {
                        let path = store.still_path(&report.id, &still.token);
                        index.add(still.token.clone(), path, still.saved);
                    }
                }
                index.expire(started);
                reports.retain(|report| {
                    !saved
                        .iter()
                        .any(|incident| incident.id == report.id && incident.is_open())
                });
                let mut reels = Reels::default();
                for incident in &saved {
                    let recent = incident.ended.is_some_and(|at| started < at + FILM_AGAIN);
                    let footage = store.footage(&incident.id);
                    if footage.map_or(recent, |footage| footage.more && incident.ended.is_some()) {
                        reels.follow(incident, config.before.into(), started, &store);
                    }
                }
                let engine = Engine::resume(saved, started);
                (engine, Reporter::resume(reports), index, reels)
            })
            .map_err(|err| format!("Could not read the saved incidents: {err}"))
            .and_then(|(engine, reporter, index, reels)| {
                Ok(Self {
                    memory: files.memory(),
                    checks: Checks::default(),
                    home: None,
                    activity: Activity::default(),
                    alarm_lost: None,
                    threatened: None,
                    layout: fs::read(files.layout())
                        .ok()
                        .and_then(|bytes| serde_json::from_slice(&bytes).ok()),
                    files,
                    config,
                    controls,
                    people,
                    people_known,
                    engine,
                    store,
                    http: crate::frigate::client().map_err(|err| err.to_string())?,
                    gotify_http: gotify::client()?,
                    events,
                    layout_due: Instant::now(),
                    layout_busy: false,
                    link: None,
                    generation: 0,
                    fetch: None,
                    sending: BTreeMap::new(),
                    asking: Vec::new(),
                    checking: false,
                    catch_up: CatchUp::now(),
                    reporter,
                    gathering: false,
                    writing: None,
                    draft: None,
                    unchecked: None,
                    reporting: BTreeMap::new(),
                    mailing: None,
                    showing: None,
                    repicture: false,
                    linked: None,
                    picture: None,
                    published: BTreeMap::new(),
                    faults: BTreeMap::new(),
                    gotify_faults: BTreeMap::new(),
                    index,
                    links: None,
                    links_retry: Instant::now(),
                    next_prune: started + 3600,
                    status: None,
                    live: Live::begin(started),
                    saved: false,
                    reels,
                    filming: None,
                    unfilmed: None,
                    videos: BTreeMap::new(),
                })
            })
    }

    fn receivers(&self) -> Vec<(String, Gotify)> {
        let people = self.people.iter();
        people
            .filter_map(|person| Some((person.id.clone(), person.gotify.clone()?)))
            .collect()
    }

    fn follow_people(&mut self) {
        match self.files.people(&self.config) {
            Ok(people) => {
                let before = std::mem::replace(&mut self.people, people);
                let gotify = |people: &[Person], id: &str| {
                    let person = people.iter().find(|person| person.id == *id);
                    person.and_then(|person| person.gotify.clone())
                };
                self.gotify_faults.retain(|id, _| {
                    let now = gotify(&self.people, id);
                    now.is_some() && now == gotify(&before, id)
                });
                self.people_known = true;
                self.fault("people", None);
            }
            Err(err) => self.fault("people", Some(err)),
        }
    }

    fn gotify_fault(&mut self, person: &str, error: Option<String>) {
        let has_gotify = |known: &Person| known.id == person && known.gotify.is_some();
        match error.filter(|_| self.people.iter().any(has_gotify)) {
            Some(error) => {
                if self.gotify_faults.get(person) != Some(&error) {
                    eprintln!("Ruru security agent: {error}");
                }
                self.gotify_faults.insert(person.into(), error);
            }
            None => {
                self.gotify_faults.remove(person);
            }
        }
    }

    fn problems(&self) -> Vec<String> {
        let gotify = self.people.iter().filter_map(|person| {
            let error = self.gotify_faults.get(&person.id)?;
            Some(format!("Messages do not reach {}. {error}", person.name))
        });
        self.faults.values().cloned().chain(gotify).collect()
    }

    fn fault(&mut self, what: &'static str, error: Option<String>) {
        match error {
            Some(error) => {
                if self.faults.get(what) != Some(&error) {
                    eprintln!("Ruru security agent: {error}");
                }
                self.faults.insert(what, error);
            }
            None => {
                self.faults.remove(what);
            }
        }
    }

    fn follow_settings(&mut self) -> bool {
        match self.files.config() {
            Ok(config) => {
                if config.frigate_url != self.config.frigate_url {
                    self.layout = None;
                    self.layout_due = Instant::now();
                }
                if config.ai != self.config.ai {
                    self.fault("ai", None);
                }
                if config.report_ai() != self.config.report_ai() {
                    self.fault("report", None);
                }
                if config.reports.mail != self.config.reports.mail || !config.reports.email {
                    self.fault("mail", None);
                }
                if config.reports.keep_days != self.config.reports.keep_days {
                    self.next_prune = 0;
                }
                if config.reports.home_assistant != self.config.reports.home_assistant {
                    self.repicture = true;
                }
                self.change_home(&config);
                if config != self.config {
                    self.catch_up = CatchUp::now();
                }
                self.config = config;
                self.fault("settings", None);
            }
            Err(err) => self.fault("settings", Some(err)),
        }
        self.follow_people();
        if let Ok(controls) = self.files.controls() {
            self.set_controls(controls);
        }
        let wanted = self.config.connection.clone();
        if !self.config.enabled {
            self.engine.abandon(now());
            self.picture = None;
            self.stop_fetch();
            self.stop_asking();
            self.stop_writing();
            self.stop_filming();
            self.reels = Reels::default();
            self.home = None;
            self.threatened = None;
            self.reporter.abandon();
            if self.link.is_none() {
                if wanted.is_none() || self.link_cleaned() {
                    return !self.retire();
                }
                self.start_link();
            }
            self.close_link(true);
            return true;
        }
        match &self.link {
            Some(link) if wanted.as_ref() != Some(&link.connection) => {
                let forget = wanted
                    .as_ref()
                    .is_none_or(|new| !new.same_device(&link.connection));
                if !self.close_link(forget) {
                    self.link = None;
                }
            }
            Some(_) => {}
            None => self.start_link(),
        }
        self.follow_home();
        self.fault(
            "connection",
            self.config.connection.is_none().then(|| {
                "Turn on Connect to Home Assistant to use the security agent.".to_string()
            }),
        );
        true
    }

    fn link_cleaned(&self) -> bool {
        self.published.contains_key(CLEANED)
    }

    fn retire(&mut self) -> bool {
        let Ok(_lock) = self.files.lock() else {
            return false;
        };
        if self.files.config().is_ok_and(|config| config.enabled) {
            self.published.clear();
            return false;
        }
        if let Err(err) = self.files.set_active(false) {
            self.fault("settings", Some(err));
            return false;
        }
        setup::forget_service();
        true
    }

    fn start_link(&mut self) {
        let Some(connection) = self.config.connection.clone() else {
            return;
        };
        self.generation += 1;
        self.published.clear();
        if self
            .linked
            .as_ref()
            .is_some_and(|last| !last.same_device(&connection))
        {
            self.repicture = true;
        }
        self.linked = Some(connection.clone());
        let wire = Wire::new(
            Topics::new(&connection.device_id, &connection.discovery_prefix),
            crate::host_controls::device(),
            &connection.frigate_prefix,
        );
        let task = async_runtime::spawn(connect(
            self.generation,
            connection.clone(),
            wire.client_id(),
            wire.topic("availability"),
            wire.subscriptions(),
            wire.frigate_status().into(),
            self.events.clone(),
        ));
        self.link = Some(Link {
            generation: self.generation,
            connection,
            wire,
            client: None,
            unacked: 0,
            closing: false,
            forgetting: false,
            task,
        });
    }

    fn close_link(&mut self, forget: bool) -> bool {
        let Some(link) = &mut self.link else {
            return false;
        };
        if link.closing {
            return true;
        }
        if link.client.is_none() {
            return false;
        }
        let messages = if forget {
            link.wire.cleanup()
        } else {
            vec![Message::retained(
                link.wire.topic("availability"),
                "offline",
            )]
        };
        link.closing = messages
            .into_iter()
            .all(|message| link.publish(message.topic, message.retain, message.payload));
        link.forgetting = link.closing && forget;
        link.finish();
        true
    }

    fn set_controls(&mut self, controls: Controls) {
        if self.controls.analysis != controls.analysis && !self.armed() {
            self.threatened = None;
            self.checks.start_afresh();
        }
        if self.controls.analysis && !controls.analysis {
            self.controls.analysis = false;
            self.drop_unwatched(now());
        }
        if controls.analysis && !self.controls.analysis {
            self.catch_up = CatchUp::now();
        }
        self.controls = controls;
        if self.controls.analysis != self.memory.analysis_since.is_some() {
            self.remember(Memory {
                analysis_since: self.controls.analysis.then(now),
                ..self.memory.clone()
            });
        }
    }

    fn change_controls(&mut self, change: impl FnOnce(&mut Controls)) {
        match self.files.change_controls(change) {
            Ok(controls) => self.set_controls(controls),
            Err(err) => self.fault("settings", Some(err)),
        }
    }

    fn stop_fetch(&mut self) {
        if let Some(fetch) = self.fetch.take() {
            fetch.task.abort();
        }
    }

    fn stop_filming(&mut self) {
        if let Some(filming) = self.filming.take() {
            filming.task.abort();
        }
    }

    fn stop_asking(&mut self) {
        for asking in self.asking.drain(..) {
            asking.task.abort();
        }
        self.checks.dropped();
    }

    fn change_home(&mut self, config: &Config) {
        let (old, new) = (&self.config.home, &config.home);
        if !new.same_connection(old) {
            self.home = None;
            self.activity.is_up(false, now());
            let kept = if new.url == old.url {
                new.clone()
            } else {
                home::Home::default()
            };
            let followed = kept.followed();
            let dropped = !old.followed().iter().all(|id| followed.contains(id));
            self.activity.keep(&kept);
            self.engine.keep_activity(&kept);
            if dropped {
                self.stop_asking();
                self.checks.start_afresh();
                self.free_the_ai();
                self.stop_writing();
            }
        }
        let (old, new) = (&self.config.home, &config.home);
        let another =
            new.has_alarm() != old.has_alarm() || new.alarm != old.alarm || new.url != old.url;
        if another {
            self.alarm_lost = None;
            self.fault("alarm", None);
            self.threatened = None;
            self.checks.start_afresh();
        }
        if another || !new.has_alarm() {
            let known = Memory {
                down: self.memory.down.clone(),
                analysis_since: self.memory.analysis_since,
                ..Memory::default()
            };
            self.remember(known);
        }
    }

    fn follow_home(&mut self) {
        if !self.config.home.chosen() {
            self.home = None;
            self.activity = Activity::default();
            return self.fault("home", None);
        }
        if self.home.is_none() {
            self.generation += 1;
            let generation = self.generation;
            let task = home::follower(self.config.home.clone(), generation, self.events.clone());
            self.home = Some(HomeLink { generation, task });
        }
    }

    fn remember(&mut self, memory: Memory) {
        if self.memory == memory {
            return;
        }
        self.memory = memory;
        if let Err(err) = self.files.save_memory(&self.memory) {
            self.fault("storage", Some(err));
        }
    }

    fn armed(&self) -> bool {
        self.config.home.has_alarm() && self.memory.alarm.as_deref().is_some_and(home::is_armed)
    }

    fn on_guard(&self) -> bool {
        self.controls.analysis || self.armed()
    }

    fn on_guard_since(&self) -> Option<u64> {
        if self.armed() {
            self.memory.armed_since
        } else {
            self.memory.analysis_since
        }
    }

    fn guards(&self, cameras: &[String]) -> bool {
        let home = &self.config.home;
        !home.has_alarm() || cameras.iter().any(|camera| home.watches(camera))
    }

    fn heard_home(&mut self, heard: Heard) {
        let now = now();
        match heard {
            Heard::OneArea => self.activity.one_area = true,
            Heard::Up => {
                self.activity.is_up(true, now);
                self.fault("home", None);
            }
            Heard::Down(why) => {
                self.activity.is_up(false, now);
                self.fault("home", Some(why));
            }
            Heard::States(event) => {
                let home = &self.config.home;
                if let Some(panel) = self.activity.apply(home, &self.memory, &event, now) {
                    self.alarm_is(panel, now);
                }
            }
        }
    }

    fn watch_alarm(&mut self, now: u64) {
        let home = &self.config.home;
        if home.has_alarm() && !self.activity.is_listed() {
            if !self.faults.contains_key("alarm") {
                self.alarm_lost = None;
            }
            return;
        }
        let lost = self.activity.alarm_lost(home);
        let Some(lost) = lost.filter(|_| home.has_alarm()) else {
            self.alarm_lost = None;
            return self.fault("alarm", None);
        };
        if now < *self.alarm_lost.get_or_insert(now) + ALARM_LOST {
            return;
        }
        let why = match lost {
            Absence::Gone => {
                if self.armed() {
                    let gone = Panel {
                        state: "disarmed".into(),
                        cause: Cause::default(),
                        same_delay: false,
                        gap: true,
                    };
                    self.alarm_is(gone, now);
                }
                "Home Assistant does not have the alarm you chose, so it counts as off. Choose it again in Settings → Security agent.".into()
            }
            Absence::Silent => format!(
                "Home Assistant does not know whether your alarm is on. Until it does, Ruru counts it as {}, as it last saw it.",
                if self.armed() { "on" } else { "off" }
            ),
        };
        self.fault("alarm", Some(why));
    }

    fn alarm_is(&mut self, panel: Panel, now: u64) {
        let Panel {
            state,
            cause,
            same_delay,
            gap,
        } = panel;
        let before = self.memory.alarm.clone();
        let mut memory = self.memory.clone();
        memory.pending = (state == "pending").then(|| cause.clone());
        let detected = memory.confirmed.is_some_and(|at| {
            let exactly = memory.confirmed_exactly;
            let latest = exactly.unwrap_or((at + 1) * home::SECOND);
            now < at + CONFIRMED_FOR && (!gap || latest <= cause.since)
        });
        let unchanged = before.as_ref() == Some(&state);
        let own = match state.as_str() {
            "pending" if unchanged => memory.own && (same_delay || detected),
            "pending" => detected,
            "triggered" => detected || (memory.own && same_delay),
            _ => false,
        };
        let own = own && !cause.another;
        memory.own = own;
        let sounds = (state == "triggered").then_some(cause.since);
        let another = sounds.is_some() && memory.sounded != sounds;
        memory.sounded = sounds;
        if unchanged && !another {
            return self.remember(memory);
        }
        let went_off = state == "triggered" && before.is_some();
        if !home::is_armed(&state) {
            memory.confirmed = None;
            memory.confirmed_exactly = None;
            memory.down = Down::default();
            self.threatened = None;
        }
        let was_armed = before.as_deref().is_some_and(home::is_armed);
        if home::is_armed(&state) != was_armed {
            memory.armed_since = (!was_armed).then_some(now);
            self.threatened = None;
            self.checks.start_afresh();
            if !was_armed {
                self.catch_up = CatchUp::now();
            }
        }
        memory.alarm = Some(state);
        self.remember(memory);
        if !self.armed() {
            self.drop_unwatched(now);
        }
        if went_off && !own {
            self.alarm_went_off(Alarm {
                at: now,
                mode: cause.mode,
                sensors: cause.sensors,
            });
        }
    }

    fn drop_unwatched(&mut self, now: u64) {
        if self.controls.analysis {
            return;
        }
        let guarded = self.armed() && self.config.ai.chosen();
        let home = &self.config.home;
        self.engine.drop_reviews(now, |review| {
            guarded && review.alert && home.watches(&review.camera) && matters(&review.objects)
        });
    }

    fn alarm_went_off(&mut self, alarm: Alarm) {
        let now = alarm.at;
        let listed = self.layout.as_ref().map(|layout| layout.cameras.clone());
        let listed = listed.unwrap_or_default();
        let mut cameras = self.config.home.cameras.clone();
        cameras.retain(|camera| listed.is_empty() || listed.contains(camera));
        if cameras.is_empty() {
            cameras = listed;
        }
        cameras.truncate(crate::settings::MAX_TILES);
        self.engine.ai = self.config.ai.chosen() && !cameras.is_empty();
        self.engine.alarm(&cameras, alarm, || Store::new_id(now));
        self.checks.follow(self.engine.open());
        self.checks.scan(&cameras, &[], true);
    }

    fn stop_writing(&mut self) {
        if let Some(writing) = self.writing.take() {
            writing.task.abort();
        }
        self.draft = None;
        self.unchecked = None;
    }

    fn handle(&mut self, event: Event) {
        match event {
            Event::Up(generation, client) => {
                if let Some(link) = self.link.as_mut().filter(|l| l.generation == generation) {
                    link.client = Some(client);
                    link.unacked = 0;
                    self.showing = None;
                    self.published.clear();
                    self.catch_up = CatchUp::now();
                    self.fault("broker", None);
                }
            }
            Event::Acked(generation) => {
                if let Some(link) = self.link.as_mut().filter(|l| l.generation == generation) {
                    link.unacked = link.unacked.saturating_sub(1);
                    link.finish();
                    if let Some((_, left)) = &mut self.showing {
                        *left = left.saturating_sub(1);
                    }
                    if let Some((id, _)) = self.showing.take_if(|(_, left)| *left == 0) {
                        self.reporter.shown(&id);
                    }
                }
            }
            Event::Down(generation, error) => {
                if self
                    .link
                    .as_ref()
                    .is_some_and(|link| link.generation == generation)
                {
                    self.published.clear();
                    if self.showing.take().is_some() {
                        self.repicture = true;
                    }
                    match error {
                        Some(error) => {
                            if let Some(link) = &mut self.link {
                                link.client = None;
                                link.closing = false;
                                link.forgetting = false;
                            }
                            self.fault("broker", Some(error));
                        }
                        None => {
                            let forgot = self.link.take().is_some_and(|link| link.forgetting);
                            if forgot && !self.config.enabled {
                                self.published.insert(CLEANED.into(), String::new());
                            }
                        }
                    }
                }
            }
            Event::Heard(generation, publish) => {
                let Some(link) = self.link.as_ref().filter(|link| {
                    link.generation == generation && !link.closing && self.config.enabled
                }) else {
                    return;
                };
                match link.wire.read(&publish) {
                    Ok(Some(input)) => self.input(input),
                    Ok(None) => {}
                    Err(err) => self.fault("request", Some(err)),
                }
            }
            Event::Shot(sequence, result) => {
                if self.fetch.as_ref().is_some_and(|f| f.sequence == sequence)
                    && let Some(fetch) = self.fetch.take()
                {
                    self.fetched(fetch, result);
                }
            }
            Event::Delivered(person, result) => {
                if let Some((id, index)) = self.sending.remove(&person) {
                    self.engine.sent(&person, &id, index, result.is_ok(), now());
                    self.gotify_fault(&person, result.err());
                }
            }
            Event::Home(generation, heard) => {
                if self
                    .home
                    .as_ref()
                    .is_some_and(|home| home.generation == generation)
                {
                    self.heard_home(heard);
                }
            }
            Event::Packed(sequence, pictures) => {
                if let Some(asking) = self.asking.iter_mut().find(|a| a.sequence == sequence) {
                    asking.pictures = pictures;
                    asking.what = What::Looking;
                }
            }
            Event::Checked(sequence, checked) => {
                let place = self.asking.iter().position(|a| a.sequence == sequence);
                if let Some(check) = place.and_then(|at| self.asking.remove(at).check) {
                    self.checked(&check, *checked, now());
                }
            }
            Event::Layout(generation, result) => {
                self.layout_busy = false;
                if generation != self.layout_generation() {
                    return;
                }
                self.layout_due = Instant::now()
                    + if result.is_ok() {
                        LAYOUT_EVERY
                    } else {
                        LAYOUT_RETRY
                    };
                match result {
                    Ok(layout) if layout.known.is_empty() && self.layout.is_some() => {
                        self.layout_due = Instant::now() + LAYOUT_RETRY;
                        self.fault("frigate", None);
                    }
                    Ok(layout) => {
                        if let Ok(bytes) = serde_json::to_vec(&layout) {
                            let _ =
                                crate::host_controls::write_private(&self.files.layout(), &bytes);
                        }
                        self.layout = Some(layout);
                        self.fault("frigate", None);
                    }
                    Err(err) => self.fault("frigate", Some(err)),
                }
            }
            Event::Review(review, ended) => {
                self.checking = false;
                self.engine.review_checked(&review, ended, now());
            }
            Event::GoingOn(sequence, result) => {
                let asking = &self.catch_up.asking;
                if asking.as_ref().is_some_and(|(asked, _)| *asked == sequence) {
                    self.caught_up(result);
                }
            }
            Event::History(id, result, tracks) => {
                self.gathering = false;
                if let Err(err) = &result {
                    eprintln!("Ruru security agent: a report goes without events: {err}");
                }
                self.reporter.events(&id, result, tracks);
            }
            Event::Drafted(sequence, progress) => {
                if let Some(writing) = self.writing.as_mut().filter(|w| w.sequence == sequence) {
                    match progress {
                        Progress::Draft(draft) => {
                            self.draft = Some((writing.incident.clone(), draft));
                        }
                        Progress::Checking(unchecked) => {
                            writing.what = What::Checking;
                            self.unchecked = Some(unchecked);
                        }
                    }
                }
            }
            Event::Written(sequence, written) => {
                if self
                    .writing
                    .as_ref()
                    .is_some_and(|w| w.sequence == sequence)
                    && let Some(writing) = self.writing.take()
                {
                    self.draft = None;
                    self.unchecked = None;
                    let failed = written.findings.is_none();
                    self.fault("report", failed.then(|| written.why.clone()));
                    self.reporter.written(&writing.incident, *written);
                }
            }
            Event::Reported(person, result) => {
                if let Some(id) = self.reporting.remove(&person) {
                    self.reporter.sent(&person, &id, result.is_ok(), now());
                    self.gotify_fault(&person, result.err());
                }
            }
            Event::Filmed(sequence, done) => {
                if self
                    .filming
                    .as_ref()
                    .is_some_and(|f| f.sequence == sequence)
                    && let Some(filming) = self.filming.take()
                {
                    let Filming { incident, ask, .. } = filming;
                    self.saved |= matches!(done, footage::Done::Joined(..));
                    let why = self.reels.done(&incident, ask.as_ref(), done, now());
                    if let Some(why) = &why
                        && self.unfilmed != Some(why.clone())
                    {
                        eprintln!("Ruru security agent: {why}");
                    }
                    self.unfilmed = why;
                }
            }
            Event::Mailed(result) => {
                if let Some(id) = self.mailing.take() {
                    self.reporter.mailed(&id, result.is_ok(), now());
                    self.fault("mail", result.err());
                }
            }
        }
    }

    fn checked(&mut self, check: &Check, checked: Checked, now: u64) {
        let id = &check.incident;
        if let Some(package) = &checked.package {
            for still in &package.stills {
                let path = self.store.still_path(id, &still.token);
                self.index.add(still.token.clone(), path, still.saved);
            }
            self.engine.add_stills(id, &package.stills);
        }
        let failed = |why: &str| Assessed {
            about: Some(check.about(0)),
            result: Assessment::failed(now, why.into(), self.config.ai.label()),
            evidence: String::new(),
            stills: Vec::new(),
        };
        match checked.result {
            Ok(assessed) => {
                self.fault("ai", None);
                self.fault("pictures", None);
                let confirmed = assessed.result.confirmed();
                self.checks.since = self.on_guard_since();
                let stills = &assessed.stills;
                let counts = self.checks.answered(check, stills, confirmed, now);
                if counts && self.on_guard() {
                    let cameras = shown_on(check, &assessed);
                    if self.guards(&cameras) {
                        self.threaten(check, &cameras, &assessed, now);
                    }
                }
                self.engine.assessed(id, assessed, now);
                if check.alarm {
                    let stills = checked.package.as_ref().map(|package| &package.stills[..]);
                    self.alarm_check_worked(id, stills.unwrap_or_default(), now);
                }
            }
            Err(Failure::Pictures(why)) => {
                let assessed = failed(&why);
                self.fault("pictures", Some(why));
                self.checks.failed(check, None, now);
                self.engine.assessed(id, assessed, now);
                let of = super::incident::names(asked_about(check));
                let why = format!("Frigate gives no pictures of {of}.");
                self.alarm_check_failed(check, Trouble::Pictures, &why, now);
            }
            Err(Failure::Storage(why)) => {
                let open = self.engine.open().is_some_and(|open| open.id == *id);
                let unsaved = open && !self.store.has(id);
                let why = if unsaved {
                    "The incident could not be saved.".into()
                } else {
                    why
                };
                let assessed = failed(&why);
                self.fault("pictures", Some(why.clone()));
                self.checks.failed(check, checked.package, now);
                self.engine.assessed(id, assessed, now);
                self.alarm_check_failed(check, Trouble::Storage, &why, now);
            }
            Err(Failure::Limit(why)) => {
                let assessed = failed(&why);
                self.checks.failed(check, checked.package, now);
                self.engine.assessed(id, assessed, now);
                self.alarm_check_failed(check, Trouble::Limit, &why, now);
            }
            Err(Failure::Ai(why)) => {
                let assessed = failed(&why);
                self.fault("ai", Some(why.clone()));
                self.checks.failed(check, checked.package, now);
                self.engine.assessed(id, assessed, now);
                self.alarm_check_failed(check, Trouble::Ai, &why, now);
            }
        }
    }

    fn alarm_check_failed(&mut self, check: &Check, trouble: Trouble, why: &str, now: u64) {
        if !self.armed() || !check.alarm || self.engine.get_mut(&check.incident).is_none() {
            return;
        }
        let mut memory = self.memory.clone();
        if memory.down.failed(trouble, asked_about(check), now) {
            self.engine.tell(&check.incident, Some(why), now);
        }
        self.remember(memory);
    }

    fn alarm_check_worked(&mut self, id: &str, stills: &[Still], now: u64) {
        let mut memory = self.memory.clone();
        let room =
            !memory.down.has(Trouble::Limit) || assess::has_room_for_alarm_checks(&self.files, now);
        if memory.down.checked(stills, room, now) {
            self.engine.tell(id, None, now);
        }
        self.remember(memory);
    }

    fn watch_cameras(&mut self) {
        let lacks = |chosen: &[String], part: &str| {
            let gone = self.layout.as_ref()?.lacks(chosen);
            (!gone.is_empty()).then(|| {
                format!(
                    "Frigate no longer has {}, chosen under {part}. Choose again in Settings → Security agent.",
                    super::incident::names(&gone)
                )
            })
        };
        let home = &self.config.home;
        let guarding: &[String] = if home.has_alarm() { &home.cameras } else { &[] };
        let alarm = lacks(guarding, "Alarm cameras");
        let watched = lacks(&self.config.cameras, "What to watch");
        self.fault("alarm cameras", alarm);
        self.fault("cameras", watched);
    }

    fn watch_limit(&mut self, now: u64) {
        let used_up = self.config.ai.chosen()
            && self.memory.down.has(Trouble::Limit)
            && !assess::has_room_for_alarm_checks(&self.files, now);
        self.fault("limit", used_up.then(assess::no_alarm_checks_left));
    }

    fn threaten(&mut self, check: &Check, cameras: &[String], assessed: &Assessed, now: u64) {
        let person = assessed
            .result
            .sighting
            .is_some_and(super::Sighting::person_confirmed);
        self.threatened = Some(Threatened {
            until: now + CONFIRMED_FOR,
            attributes: json!({
                "where": super::incident::names(cameras),
                "cameras": cameras,
                "what": if person { "person" } else { "vehicle" },
                "title": assessed.result.title,
                "why": format!("{} {}", assessed.result.seen, assessed.result.why),
                "when": assess::local(now, "%Y-%m-%dT%H:%M:%S%:z"),
                "threat": assessed.result.threat,
                "confidence": assessed.result.confidence,
                "incident": check.incident,
            }),
        });
        if self.armed() {
            self.remember(Memory {
                confirmed: Some(now),
                confirmed_exactly: Some(super::micros()),
                ..self.memory.clone()
            });
        }
    }

    fn layout_generation(&self) -> u64 {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        self.config.frigate_url.hash(&mut hasher);
        hasher.finish()
    }

    fn takes(&self, event: &ReviewEvent) -> bool {
        let wanted = match event.severity {
            Severity::Alert => self.config.alerts,
            Severity::Detection => self.config.detections,
        };
        let chosen = self.config.cameras.is_empty() || self.config.cameras.contains(&event.camera);
        let guarded = event.severity == Severity::Alert
            && self.config.ai.chosen()
            && self.armed()
            && self.config.home.watches(&event.camera)
            && matters(&event.objects);
        (self.controls.analysis && wanted && chosen) || guarded
    }

    fn ask_what_goes_on(&mut self, now: u64) {
        if !self.on_guard() {
            self.catch_up = CatchUp::default();
            return self.fault("alerts", None);
        }
        let due = self.catch_up.due.is_some_and(|due| Instant::now() >= due);
        let Some(base) = self.config.frigate_url.clone().filter(|_| due) else {
            return;
        };
        self.generation += 1;
        let sequence = self.generation;
        let (http, events) = (self.http.clone(), self.events.clone());
        let since = self.memory.analysis_since;
        let since = since.filter(|_| !self.config.ai.chosen());
        let detections = self.config.detections;
        let task = async_runtime::spawn(async move {
            let found = async {
                let alerts = frigate::going_on(&http, &base, now).await?;
                let (left, unsure) = match since {
                    Some(since) => frigate::left(&http, &base, &alerts, since, detections).await,
                    None => (BTreeSet::new(), None),
                };
                Ok(GoingOn {
                    alerts,
                    left,
                    unsure: unsure.map(|err| err.to_string()),
                })
            };
            let found = found
                .await
                .map_err(|err: crate::frigate::FrigateError| err.to_string());
            let _ = events.send(Event::GoingOn(sequence, found));
        });
        self.catch_up.due = None;
        self.catch_up.asking = Some((sequence, task));
    }

    fn caught_up(&mut self, result: Result<GoingOn, String>) {
        self.catch_up.asking = None;
        let now = now();
        match result {
            Ok(found) => {
                let reach = if self.catch_up.again {
                    LOOK_AGAIN.as_secs()
                } else {
                    CAUGHT_UP
                };
                let mut waits = false;
                let since = self.on_guard_since().unwrap_or_default();
                self.engine.since = since.max(now.saturating_sub(reach));
                for event in found.alerts {
                    self.engine.notice(&event, now);
                    if !self.takes(&event) {
                        continue;
                    }
                    if found.left.contains(&event.id) && !self.engine.knows_review(&event.id) {
                        waits = true;
                    } else {
                        self.engine.review(event, now, || Store::new_id(now));
                    }
                }
                if let Some(err) = found.unsure.filter(|_| waits) {
                    return self.try_later(&err);
                }
                self.catch_up = CatchUp::default();
                self.fault("alerts", None);
                if waits {
                    self.catch_up.due = Some(Instant::now() + LOOK_AGAIN);
                    self.catch_up.again = true;
                }
            }
            Err(err) => self.try_later(&err),
        }
    }

    fn try_later(&mut self, err: &str) {
        let wait = CATCH_UP_RETRY * 2u32.pow(self.catch_up.failed.min(5));
        self.catch_up.due = Some(Instant::now() + wait.min(CATCH_UP_RETRY_MOST));
        self.catch_up.failed = self.catch_up.failed.saturating_add(1);
        self.catch_up.again = false;
        if self.catch_up.failed >= CATCH_UP_QUIET_TRIES {
            let why = format!("Ruru does not know which alerts are still going on. {err}");
            self.fault("alerts", Some(why));
        }
    }

    fn input(&mut self, input: Input) {
        let now = now();
        match input {
            Input::Review(event) => {
                self.engine.notice(&event, now);
                let over =
                    event.stage == frigate::Stage::End && self.engine.knows_review(&event.id);
                if over || self.takes(&event) {
                    self.engine.since = self.on_guard_since().unwrap_or_default();
                    self.engine.review(event, now, || Store::new_id(now));
                }
            }
            Input::Request(request) => self.request(&request),
            Input::Analyse => {
                let Controls {
                    target, minutes, ..
                } = self.controls.clone();
                self.report_recent(&target, minutes);
            }
            Input::Response(answer) => {
                let response = Response {
                    response: answer.response,
                    at: now,
                    by: None,
                };
                self.respond(&answer.incident, response);
            }
            Input::Analysis(on) => self.change_controls(|controls| controls.analysis = on),
            Input::Minutes(minutes) => self.change_controls(|controls| controls.minutes = minutes),
            Input::Target(target) => {
                if super::wire::targets(self.layout.as_ref(), &self.controls).contains(&target) {
                    self.change_controls(|controls| controls.target = target);
                }
            }
            Input::HomeAssistantStarted => self.published.clear(),
            Input::FrigateStarted => {
                self.catch_up = CatchUp::now();
                self.layout_due = Instant::now();
            }
        }
    }

    fn respond(&mut self, id: &str, response: Response) {
        let in_hand = self.reporter.respond(id, &response);
        let result = if let Some(incident) = self.engine.get_mut(id) {
            response.keep(&mut incident.responses);
            Ok(())
        } else {
            match self.store.load(id) {
                Ok(mut incident) => {
                    response.keep(&mut incident.responses);
                    self.store.save(&incident)
                }
                Err(_) if in_hand => Ok(()),
                Err(_) => self.store.load_report(id).and_then(|mut report| {
                    response.keep(&mut report.responses);
                    self.store.save_report(&report)
                }),
            }
        };
        self.fault(
            "request",
            result
                .err()
                .map(|err| format!("A response could not be saved: {err}")),
        );
    }

    fn request(&mut self, request: &Request) {
        match request.resolve(self.layout.as_ref()) {
            Ok(cameras) => {
                let now = now();
                let (near, unknown) = request.nearest(&cameras);
                self.engine
                    .request(&cameras, request, now, || Store::new_id(now));
                self.checks.follow(self.engine.open());
                self.checks.scan(&cameras, &near, false);
                self.fault(
                    "request",
                    unknown.map(|name| {
                        format!("A request says {name} is near, but does not ask about it.")
                    }),
                );
            }
            Err(err) => self.fault("request", Some(err)),
        }
    }

    fn report_recent(&mut self, target: &str, minutes: u8) {
        let result = Request::recent(target, minutes, "Recent events")
            .resolve(self.layout.as_ref())
            .and_then(|cameras| {
                self.begin_recent(&wire::target_label(target), cameras, minutes)
                    .map_err(|err| format!("A report could not be saved: {err}"))
            });
        self.fault("request", result.err());
    }

    fn begin_recent(
        &mut self,
        label: &str,
        cameras: Vec<String>,
        minutes: u8,
    ) -> std::io::Result<()> {
        let now = now();
        let from = now.saturating_sub(u64::from(minutes) * 60);
        let incidents = self.store.newest(OVERLAPPING, |incident| {
            incident.ended.is_none_or(|ended| ended >= from)
        })?;
        let id = Store::new_id(now);
        let mut report = Report::on_recent(id, label, cameras, minutes, &incidents, now);
        let since = from.saturating_sub(home::BEFORE);
        report.activity = self.activity.since(since);
        report.missed = self.config.home.chosen() && self.activity.missed(since);
        if self.reporter.busy_with(&report.title) {
            return Ok(());
        }
        self.store.begin_report(&report)?;
        let earlier: Vec<Still> = incidents
            .iter()
            .flat_map(|incident| &incident.stills)
            .filter(|still| still.shows >= from && report.cameras.contains(&still.camera))
            .cloned()
            .collect();
        for still in report::spread(&earlier, report::PICTURES / 2) {
            let copied = incidents
                .iter()
                .find(|incident| incident.stills.contains(&still))
                .and_then(|incident| {
                    fs::read(self.store.still_path(&incident.id, &still.token)).ok()
                })
                .map(|jpeg| self.store.save_still(&report.id, &jpeg))
                .transpose()?;
            if let Some(token) = copied {
                let path = self.store.still_path(&report.id, &token);
                self.index.add(token.clone(), path, now);
                report.stills.push(Still {
                    token,
                    saved: now,
                    ..still
                });
            }
        }
        self.reporter.add(report);
        Ok(())
    }

    fn fetched_for_report(&mut self, id: &str, shot: &Shot, result: Result<Vec<u8>, StillError>) {
        let saved = now();
        let still = result
            .ok()
            .filter(|_| self.store.has(id))
            .and_then(|jpeg| self.store.save_still(id, &jpeg).ok())
            .map(|token| Still {
                token,
                camera: shot.camera.clone(),
                shows: shot.at.unwrap_or(saved),
                saved,
                close: false,
            });
        if let Some(still) = &still {
            let path = self.store.still_path(id, &still.token);
            self.index.add(still.token.clone(), path, saved);
        }
        self.reporter.shot(id, shot, still);
    }

    fn fetched(&mut self, fetch: Fetch, result: Result<Vec<u8>, StillError>) {
        let Fetch { incident, shot, .. } = fetch;
        if self.reporter.wants(&incident, &shot) {
            return self.fetched_for_report(&incident, &shot, result);
        }
        let open = self.engine.open().is_some_and(|open| open.id == incident);
        if !open && !self.store.has(&incident) {
            return;
        }
        let jpeg = match result {
            Ok(jpeg) => jpeg,
            Err(err) => {
                self.engine
                    .shot_failed(&incident, &shot, err.unreachable, now());
                if shot.at.is_none() || err.unreachable {
                    self.fault("still", Some(err.message));
                }
                return;
            }
        };
        match self.store.save_still(&incident, &jpeg) {
            Ok(token) => {
                let saved = now();
                self.index.add(
                    token.clone(),
                    self.store.still_path(&incident, &token),
                    saved,
                );
                let still = Still {
                    token,
                    camera: shot.camera.clone(),
                    shows: shot.at.unwrap_or(saved),
                    saved,
                    close: false,
                };
                self.engine.shot_saved(&incident, &shot, still);
                if shot.at.is_none() {
                    self.picture = Some(jpeg);
                    self.fault("still", None);
                    self.fault("pictures", None);
                }
                self.fault("storage", None);
            }
            Err(err) => {
                self.engine.shot_failed(&incident, &shot, false, now());
                self.fault(
                    "storage",
                    Some(format!("A still could not be saved: {err}")),
                );
            }
        }
    }

    fn drive(&mut self) {
        let now = now();
        if self.config.enabled {
            let receivers = self.receivers();
            let ids: Vec<_> = receivers.iter().map(|(id, _)| id.clone()).collect();
            self.engine.brief = (!self.config.remote_address.is_empty()).then(|| Brief {
                cameras: self
                    .layout
                    .as_ref()
                    .map_or(0, |layout| layout.cameras.len()),
                ai: self.config.ai.chosen(),
                report: self.config.reports.gotify,
            });
            self.engine.holding = !self.people_known;
            self.reporter.holding = !self.people_known;
            self.engine.ai = self.config.ai.chosen();
            self.engine.before = self.config.before.into();
            self.checks.follow(self.engine.open());
            if let Some(started) = self.engine.open().map(|open| open.started) {
                let from = started.saturating_sub(home::BEFORE);
                let missed = self.config.home.chosen() && self.activity.missed(from);
                self.engine.note_activity(self.activity.since(from), missed);
            }
            self.watch_alarm(now);
            self.watch_limit(now);
            self.watch_cameras();
            self.ask_what_goes_on(now);
            self.engine.tick(now, &ids);
            self.save();
            self.start_fetch();
            self.start_checks(now);
            let busy = self.config.ai.chosen() && self.checks.busy(now);
            self.engine.hold_open(busy || !self.asking.is_empty());
            self.join_report();
            for (person, gotify) in &receivers {
                self.send_message(person, gotify, now);
            }
            self.save();
            self.drive_reports(now, &receivers, &ids);
        }
        self.save();
        self.film(now);
        self.tell(now);
        self.publish_states();
        self.report();
    }

    fn film(&mut self, now: u64) {
        let Some(base) = self.config.frigate_url.clone() else {
            return;
        };
        if !self.config.enabled || self.config.remote_address.is_empty() {
            return;
        }
        if let Some(incident) = self.engine.open() {
            let before = self.config.before.into();
            self.reels.follow(incident, before, now, &self.store);
        }
        if self.filming.is_some() {
            return;
        }
        let answers = self.reels.answers(now).into_iter();
        self.videos
            .extend(answers.map(|(id, video)| (id, (video, now))));
        for (id, footage) in self.reels.finished(now) {
            self.saved = true;
            if let Err(err) = self.store.list_footage(&id, &footage) {
                eprintln!("Ruru security agent: footage could not be finished: {err}");
            }
        }
        let Some((incident, work)) = self.reels.next(now) else {
            return;
        };
        self.generation += 1;
        let sequence = self.generation;
        let (http, events) = (self.http.clone(), self.events.clone());
        let ask = match &work {
            Work::Look(ask) => Some(ask.clone()),
            Work::Join(_) => None,
        };
        let path = self.store.take_path(&incident, sequence);
        let root = self.files.incidents();
        let task = async_runtime::spawn(async move {
            let done = match work {
                Work::Look(ask) => footage::look(&http, &base, &ask, path).await,
                Work::Join(join) => footage::join(&http, &base, join, root).await,
            };
            let _ = events.send(Event::Filmed(sequence, done));
        });
        self.filming = Some(Filming {
            sequence,
            incident,
            ask,
            task,
        });
    }

    fn make_video(&mut self, id: &str, now: u64) {
        let able = self.config.enabled && !self.config.remote_address.is_empty();
        let Ok(incident) = self.store.load(id) else {
            return;
        };
        if able && incident.ended.is_some() {
            let before = self.config.before.into();
            self.videos.remove(id);
            self.reels.ask(&incident, before, now, &self.store);
        }
    }

    fn send_message(&mut self, person: &str, gotify: &Gotify, now: u64) {
        if self.sending.contains_key(person) {
            return;
        }
        let Some((id, index, message)) = self.engine.start_send(person, now) else {
            return;
        };
        if !self.save() && !message.is_urgent() {
            self.engine.sent(person, &id, index, false, now);
            return;
        }
        let links = &self.config.link_address;
        let body = gotify::payload(
            &message,
            (!links.is_empty()).then_some(links.as_str()),
            self.page(&id, person).as_deref(),
        );
        let (http, events) = (self.gotify_http.clone(), self.events.clone());
        let (whose, gotify) = (person.to_string(), gotify.clone());
        async_runtime::spawn(async move {
            let result = gotify::send(&http, &gotify, &body).await;
            let _ = events.send(Event::Delivered(whose, result));
        });
        self.sending.insert(person.into(), (id, index));
    }

    fn doing(&self) -> BTreeMap<String, (What, usize)> {
        let mut doing = BTreeMap::new();
        if !self.config.enabled {
            return doing;
        }
        if let Some((id, what)) = self.reporter.gathering() {
            doing.insert(id.to_string(), (what, 0));
        }
        if self.config.frigate_url.is_some()
            && let Some((id, _)) = self.engine.next_shot(now())
            && self
                .engine
                .open()
                .is_some_and(|open| open.stills.is_empty())
        {
            doing.insert(id, (What::Pictures, 0));
        }
        for asked in self.writing.iter().chain(&self.asking) {
            doing.insert(asked.incident.clone(), (asked.what, asked.pictures));
        }
        doing
    }

    fn tell(&mut self, now: u64) {
        let making = self.reels.ended().map(|id| (id.into(), Video::Making));
        let answers = self.videos.iter();
        let videos = answers
            .filter_map(|(id, (video, _))| Some((id.clone(), (*video)?)))
            .chain(making)
            .collect();
        self.saved |= self.live.show_videos(now, videos);
        let doing = self.doing();
        let home = &self.config.home;
        let house = self.config.enabled.then(|| self.activity.house(home));
        if self
            .live
            .update(now, self.saved, doing, self.draft.as_ref(), house.flatten())
        {
            self.saved = false;
            let _ = self.files.save_live(&self.live);
        }
    }

    fn fall_silent(&self) {
        let _ = self.files.save_live(&Live::begin(now()));
    }

    fn page(&self, id: &str, person: &str) -> Option<String> {
        let (address, key) = (&self.config.remote_address, &self.config.link_key);
        (!address.is_empty()).then(|| {
            let page = format!("{address}/incidents/{id}");
            if key.is_empty() {
                page
            } else {
                format!("{page}#{}", link_code(key, person, id))
            }
        })
    }

    fn join_report(&mut self) {
        let report = self
            .engine
            .awaits_report()
            .and_then(|id| self.store.load_report(id).ok())
            .filter(|report| report.written.is_some());
        if let Some(report) = report {
            self.engine.report_ready(&report);
        }
    }

    fn drive_reports(&mut self, now: u64, receivers: &[(String, Gotify)], ids: &[String]) {
        if !self.gathering
            && let Some(report) = self.reporter.wants_events()
        {
            self.gathering = true;
            let (id, cameras) = (report.id.clone(), report.cameras.clone());
            let (from, to) = (report.from, report.to);
            let triggers = report.triggers.clone();
            let (http, events) = (self.http.clone(), self.events.clone());
            let base = self.config.frigate_url.clone();
            async_runtime::spawn(async move {
                let Some(base) = base else {
                    let none = Err("There is no Frigate address.".into());
                    let _ = events.send(Event::History(id, none, Vec::new()));
                    return;
                };
                let found = frigate::history(&http, &base, &cameras, from, to)
                    .await
                    .map_err(|err| err.to_string());
                let tracks = match &found {
                    Ok(_) => frigate::tracks(&http, &base, &cameras, from, to, &triggers).await,
                    Err(_) => Ok(Vec::new()),
                };
                let tracks = tracks.unwrap_or_else(|err| {
                    eprintln!("Ruru security agent: a report goes without paths: {err}");
                    Vec::new()
                });
                let _ = events.send(Event::History(id, found, tracks));
            });
        }
        self.start_writing(now);
        let reports = self.config.reports.clone();
        let off = |channel| match channel {
            Channel::Gotify => !reports.gotify,
            Channel::Email => !reports.email || !reports.mail.chosen(),
            Channel::HomeAssistant => !reports.home_assistant,
        };
        self.reporter.tick(now, off, ids);
        for (person, gotify) in receivers {
            self.send_report(person, gotify, now);
        }
        self.mail_report(now);
    }

    fn send_report(&mut self, person: &str, gotify: &Gotify, now: u64) {
        if self.reporting.contains_key(person) {
            return;
        }
        let engine = &self.engine;
        let held = |id: &str| engine.holds(id, person);
        let Some(report) = self.reporter.start_send(person, now, held) else {
            return;
        };
        let id = report.id.clone();
        if !self.save() {
            self.reporter.sent(person, &id, false, now);
            return;
        }
        let links = &self.config.link_address;
        let links = (!links.is_empty()).then_some(links.as_str());
        let body = match self.page(&id, person) {
            Some(page) => gotify::brief(&brief::reported(&report), 2, links, Some(&page)),
            None => render::gotify(&report, links, self.config.writers().ai.chosen()),
        };
        let (http, events) = (self.gotify_http.clone(), self.events.clone());
        let (whose, gotify) = (person.to_string(), gotify.clone());
        async_runtime::spawn(async move {
            let result = gotify::send(&http, &gotify, &body).await;
            let _ = events.send(Event::Reported(whose, result));
        });
        self.reporting.insert(person.into(), id);
    }

    fn mail_report(&mut self, now: u64) {
        if self.mailing.is_some() {
            return;
        }
        let Some(report) = self.reporter.start_mail(now) else {
            return;
        };
        let id = report.id.clone();
        if !self.save() {
            self.reporter.mailed(&id, false, now);
            return;
        }
        let (events, files) = (self.events.clone(), self.files.clone());
        let ai = self.config.writers().ai.chosen();
        let mail = self.config.reports.mail.clone();
        async_runtime::spawn(async move {
            let result = match super::library::letter(&files, &report, ai) {
                Ok(letter) => mail.send(letter).await,
                Err(err) => Err(err),
            };
            let _ = events.send(Event::Mailed(result));
        });
        self.mailing = Some(id);
    }

    fn start_writing(&mut self, now: u64) {
        if self.writing.is_some() {
            return;
        }
        let Some(mut report) = self.reporter.wants_words().cloned() else {
            return;
        };
        let writers = self.config.writers();
        let refused = |why: &str| Written::failed(why.into(), String::new());
        if !writers.ai.chosen() {
            let why = "No AI is chosen for reports.";
            return self.reporter.written(&report.id, refused(why));
        }
        if report.stills.is_empty() && report.events.is_empty() {
            let why = "There was no picture or event to assess.";
            return self.reporter.written(&report.id, refused(why));
        }
        let live_first =
            self.config.ai.chosen() && !self.reporter.is_next() && !self.due(now).is_empty();
        if !self.asking.is_empty() || live_first {
            return;
        }
        let turn = match assess::take_turn(&self.files, now) {
            Ok(turn) => turn,
            Err(assess::Refused::Busy) => return,
            Err(assess::Refused::Spent(why)) => {
                return self.reporter.written(&report.id, refused(&why));
            }
        };
        self.generation += 1;
        let sequence = self.generation;
        let id = report.id.clone();
        let pictures = report.stills.len();
        let (files, events) = (self.files.clone(), self.events.clone());
        let texts = self.config.report_texts();
        self.config.home.keep(&mut report.activity);
        let task = async_runtime::spawn(async move {
            let tell = |progress| {
                let _ = events.send(Event::Drafted(sequence, progress));
            };
            let written = report::write(turn, writers, files, texts, report, tell).await;
            let _ = events.send(Event::Written(sequence, Box::new(written)));
        });
        self.writing = Some(Asking {
            sequence,
            incident: id,
            pictures,
            what: What::Writing,
            check: None,
            task,
        });
    }

    fn follow_deletions(&mut self) {
        for id in self.reporter.ids() {
            if !self.store.has(&id) {
                self.forget_report(&id);
            }
        }
        let store = &self.store;
        self.reels.forget(|id| store.has(id));
        self.videos.retain(|id, _| store.has(id));
        if self
            .filming
            .as_ref()
            .is_some_and(|filming| !self.reels.is_making(&filming.incident))
        {
            self.stop_filming();
        }
    }

    fn forget_report(&mut self, id: &str) {
        if self.writing.as_ref().is_some_and(|w| w.incident == id) {
            self.stop_writing();
        }
        let store = &self.store;
        if self
            .reporter
            .forget(id, || store.reports().unwrap_or_default())
        {
            self.showing = None;
            self.repicture = true;
        }
    }

    fn save(&mut self) -> bool {
        let mut error = None;
        for incident in self.engine.take_ended() {
            if !self.config.enabled || !self.store.has(&incident.id) {
                continue;
            }
            let before = self.config.before.into();
            if !self.config.remote_address.is_empty() {
                self.reels.follow(&incident, before, now(), &self.store);
            }
            if !incident.is_told() {
                continue;
            }
            let mut report = Report::of_incident(&incident, now());
            if incident.ended_briefly() {
                report.sends[Channel::Gotify as usize].state = Delivery::Dropped;
            }
            match self.store.begin_report(&report) {
                Ok(()) => self.reporter.add(report),
                Err(err) => error = Some(format!("A report could not be saved: {err}")),
            }
        }
        for report in self.reporter.take_changed() {
            self.saved = true;
            match self.store.save_report(&report) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    self.forget_report(&report.id);
                }
                Err(err) => error = Some(format!("A report could not be saved: {err}")),
                Ok(()) => {}
            }
        }
        for incident in self.engine.take_changed() {
            self.saved = true;
            if !incident.is_open() && !self.store.has(&incident.id) {
                self.engine.forget(&incident.id);
                continue;
            }
            if let Err(err) = self.store.save(&incident) {
                error = Some(format!("An incident could not be saved: {err}"));
            }
        }
        let saved = error.is_none();
        if let Some(error) = error {
            self.fault("storage", Some(error));
        }
        saved
    }

    fn start_fetch(&mut self) {
        let Some(base) = self.config.frigate_url.clone() else {
            return;
        };
        let next = self.engine.next_shot(now());
        let Some((incident, shot)) = next.or_else(|| self.reporter.next_shot()) else {
            return;
        };
        if self
            .fetch
            .as_ref()
            .is_some_and(|fetch| fetch.shot.at.is_none() || shot.at.is_some())
        {
            return;
        }
        self.stop_fetch();
        self.generation += 1;
        let sequence = self.generation;
        let (http, events, wanted) = (self.http.clone(), self.events.clone(), shot.clone());
        let task = async_runtime::spawn(async move {
            let result = frigate::still(&http, &base, &wanted).await;
            let _ = events.send(Event::Shot(sequence, result));
        });
        self.fetch = Some(Fetch {
            sequence,
            incident,
            shot,
            task,
        });
    }

    fn due(&self, now: u64) -> Vec<Check> {
        let Some(incident) = self.engine.open() else {
            return Vec::new();
        };
        let armed = self.armed();
        self.checks.due(incident, now, |camera| {
            armed && self.config.home.watches(camera)
        })
    }

    fn start_checks(&mut self, now: u64) {
        if !self.config.ai.chosen() {
            self.stop_asking();
            self.fault("ai", None);
            return;
        }
        self.checks.since = self.on_guard_since();
        for check in self.due(now) {
            let started = if check.alarm {
                self.start_alarm_check(check, now)
            } else {
                self.start_quiet_check(check, now)
            };
            if !started {
                break;
            }
        }
    }

    fn start_alarm_check(&mut self, check: Check, now: u64) -> bool {
        let alarms = self
            .asking
            .iter()
            .filter(|asking| asking.check.as_ref().is_some_and(|check| check.alarm))
            .count();
        if alarms >= ALARM_CHECKS {
            return false;
        }
        self.free_the_ai();
        self.ask(check, None, now);
        true
    }

    fn free_the_ai(&mut self) {
        let Some(writing) = &self.writing else {
            return;
        };
        let report = writing.incident.clone();
        if let Some(unchecked) = self.unchecked.take() {
            self.stop_writing();
            self.fault("report", None);
            self.reporter.written(&report, *unchecked);
        } else if writing.what == What::Writing && self.reporter.interrupt(&report) {
            self.stop_writing();
        }
    }

    fn start_quiet_check(&mut self, check: Check, now: u64) -> bool {
        let quiet = |asking: &Asking| asking.check.as_ref().is_some_and(|check| !check.alarm);
        if self.asking.iter().any(quiet) || self.reporter.is_next() {
            return false;
        }
        let unasked = self
            .engine
            .open()
            .is_some_and(|open| open.assessments.is_empty());
        if unasked && self.unchecked.is_some() {
            self.free_the_ai();
            return false;
        }
        match assess::take_turn(&self.files, now) {
            Ok(turn) => {
                self.reporter.went_after();
                self.ask(check, Some(turn), now);
                true
            }
            Err(assess::Refused::Busy) => {
                if self
                    .writing
                    .as_ref()
                    .is_some_and(|w| w.what == What::Writing)
                {
                    self.free_the_ai();
                }
                false
            }
            Err(assess::Refused::Spent(why)) => {
                let package = check.package.clone();
                self.checks.begun(&check, now);
                let checked = Checked {
                    result: Err(Failure::Ai(why)),
                    package,
                };
                self.checked(&check, checked, now);
                false
            }
        }
    }

    fn ask(&mut self, check: Check, turn: Option<assess::Turn>, now: u64) {
        let Some(incident) = self.engine.open().cloned() else {
            return;
        };
        self.checks.begun(&check, now);
        self.generation += 1;
        let sequence = self.generation;
        let since = self.on_guard_since();
        let taker = Taker {
            http: self.http.clone(),
            base: self.config.frigate_url.clone(),
            files: self.files.clone(),
            since,
            before: if check.only_new {
                0
            } else {
                self.config.before.into()
            },
        };
        let (events, ai, texts) = (
            self.events.clone(),
            self.config.ai.clone(),
            self.config.texts(),
        );
        let home = self
            .activity
            .evidence(&self.config.home, &incident.activity);
        let (seen, earlier) = match &check.subject {
            Subject::Camera(camera) if check.only_new => {
                let mut seen = seen_on(&incident, camera, check.after);
                let missed = |at: u64| at > check.after && at + LATE <= now;
                seen.moments.retain(|at| missed(*at));
                (seen, Vec::new())
            }
            Subject::Scan { .. } if check.only_new => Default::default(),
            Subject::Camera(camera) => {
                let (mut seen, mut own) = (seen_on(&incident, camera, check.after), Vec::new());
                own.extend(own_pictures(&incident, camera, &seen.moments, now));
                own.retain(|still| since.is_none_or(|at| still.shows > at));
                let near = |at: u64| {
                    own.iter()
                        .any(|still: &Still| still.shows.abs_diff(at) <= 1)
                };
                seen.moments.retain(|at| !near(*at) && at + LATE <= now);
                (seen, own)
            }
            Subject::Scan { cameras, .. } => {
                let wanted = |still: &Still| {
                    cameras.contains(&still.camera)
                        && since.is_none_or(|at| still.shows > at)
                        && now < still.shows + RECENT
                };
                let earlier = if check.more.is_empty() {
                    assess::choose(&incident, wanted)
                } else {
                    assess::choose_more(&incident, &check.more, wanted)
                };
                (Seen::default(), earlier)
            }
        };
        let pictures = check
            .package
            .as_ref()
            .map_or(0, |package| package.stills.len());
        let asked = check.clone();
        let requests = incident.requests.len();
        let task = async_runtime::spawn(async move {
            let checked = async {
                let package = match &asked.package {
                    Some(package) => package.clone(),
                    None => {
                        let evidence = |detected| {
                            assess::evidence_with(&incident, super::now(), detected, home)
                        };
                        match taker.take(&asked, seen, earlier, evidence).await {
                            Ok(package) => Arc::new(Package {
                                requests,
                                ..package
                            }),
                            Err(why) => {
                                return Checked {
                                    result: Err(Failure::Storage(why)),
                                    package: None,
                                };
                            }
                        }
                    }
                };
                if package.stills.is_empty() {
                    let why = "There was no picture to assess.".into();
                    return Checked {
                        result: Err(Failure::Pictures(why)),
                        package: None,
                    };
                }
                if turn.is_none()
                    && let Err(why) = assess::count_alarm_check(&taker.files, super::now())
                {
                    return Checked {
                        result: Err(match why {
                            assess::Uncounted::Full(why) => Failure::Limit(why),
                            assess::Uncounted::Failed(why) => Failure::Storage(why),
                        }),
                        package: Some(package),
                    };
                }
                let _ = events.send(Event::Packed(sequence, package.stills.len()));
                let (evidence, stills) = (package.evidence.clone(), package.stills.clone());
                let id = &asked.incident;
                let assessed = assess::look(ai, taker.files, texts, id, evidence, stills).await;
                let assessed = Assessed {
                    about: Some(asked.about(package.requests)),
                    ..assessed
                };
                Checked {
                    result: if assessed.result.threat.is_some() {
                        Ok(assessed)
                    } else {
                        Err(Failure::Ai(assessed.result.why))
                    },
                    package: Some(package),
                }
            }
            .await;
            drop(turn);
            let _ = events.send(Event::Checked(sequence, Box::new(checked)));
        });
        self.asking.push(Asking {
            sequence,
            incident: check.incident.clone(),
            pictures,
            what: What::Pictures,
            check: Some(check),
            task,
        });
    }

    fn publish_states(&mut self) {
        let time = now();
        self.engine.announcements.retain(|said| said.is_fresh(time));
        let problems = self.problems();
        let on_guard = self.on_guard();
        let available = self.config.ai.chosen();
        let Some(link) = &mut self.link else { return };
        if link.client.is_none() || link.closing || !self.config.enabled {
            return;
        }
        let incident = match self.engine.latest() {
            None => "none",
            Some((_, true)) => "open",
            Some((_, false)) => "ended",
        };
        let attributes = match (self.engine.latest(), self.engine.open()) {
            (_, Some(open)) => json!({
                "id": open.id,
                "started": open.started,
                "cameras": open.cameras,
                "objects": open.objects,
                "reasons": open.reasons,
            }),
            (Some((id, _)), None) => json!({ "id": id }),
            (None, None) => json!({}),
        };
        let fault = (!problems.is_empty()).then(|| problems.join(" "));
        let mut messages = link.wire.discovery(self.layout.as_ref(), &self.controls);
        messages.extend(
            link.wire
                .states(&self.controls, incident, attributes, fault.as_deref()),
        );
        messages.extend(link.wire.assessments(
            self.engine.latest().map(|(id, _)| id),
            self.engine.assessment(),
            assess::count(&self.files, now()),
        ));
        let threatened = self.threatened.as_ref();
        let detected = on_guard && threatened.is_some_and(|threat| now() < threat.until);
        let attributes = threatened.map_or(json!({}), |threat| threat.attributes.clone());
        messages.extend(link.wire.detected(available, detected, &attributes));
        let last = self
            .reporter
            .last()
            .filter(|_| self.config.reports.home_assistant);
        messages.extend(link.wire.report(last));
        messages.push(Message::retained(link.wire.topic("availability"), "online"));
        for message in messages {
            if self.published.get(&message.topic) == Some(&message.payload) {
                continue;
            }
            if !link.publish(
                message.topic.clone(),
                message.retain,
                message.payload.clone(),
            ) {
                return;
            }
            self.published.insert(message.topic, message.payload);
        }
        let topic = link.wire.topic("announcement");
        self.engine
            .announcements
            .retain(|said| !link.publish(topic.clone(), false, said.payload()));
        if let Some(jpeg) = self.picture.take()
            && !link.publish(link.wire.topic("picture"), true, jpeg)
        {
            eprintln!("Ruru security agent: the picture was not sent.");
        }
        if self.showing.is_none() && (self.repicture || self.reporter.wants_picture().is_some()) {
            let jpeg = last
                .and_then(|report| {
                    let still = report.key_still()?;
                    fs::read(self.store.still_path(&report.id, &still.token)).ok()
                })
                .unwrap_or_default();
            let topic = link.wire.topic("report/picture");
            if link.publish(topic, true, jpeg) {
                self.repicture = false;
                self.showing = last.map(|report| (report.id.clone(), link.unacked));
            }
        }
    }

    fn report(&mut self) {
        let connected = self.link.as_ref().is_some_and(|link| link.client.is_some());
        let message = if self.config.enabled {
            self.problems().into_iter().next()
        } else {
            Some("Waiting for the broker, to remove the agent from Home Assistant.".into())
        };
        let status = (connected, message, self.gotify_faults.clone());
        if self.status.as_ref() != Some(&status) {
            setup::write_status(status.0, status.1.as_deref(), &status.2);
            self.status = Some(status);
        }
    }

    async fn tick(&mut self) -> bool {
        if !self.follow_settings() {
            return false;
        }
        let time = now();
        self.follow_deletions();
        if let Some(recent) = self.files.take_recent()
            && self.config.enabled
            && time < recent.at + RECENT_LIFE
        {
            self.report_recent(&recent.target, recent.minutes);
        }
        for given in self.files.take_responses() {
            self.respond(&given.incident, given.response);
        }
        for asked in self.files.take_videos() {
            if asked.is_fresh(time) {
                self.make_video(&asked.incident, time);
            }
        }
        if !self.layout_busy
            && self.config.enabled
            && Instant::now() >= self.layout_due
            && let Some(base) = self.config.frigate_url.clone()
        {
            self.layout_busy = true;
            let generation = self.layout_generation();
            let (http, events) = (self.http.clone(), self.events.clone());
            async_runtime::spawn(async move {
                let result = frigate::layout(&http, &base)
                    .await
                    .map_err(|err| err.to_string());
                let _ = events.send(Event::Layout(generation, result));
            });
        }
        if !self.checking
            && let Some(base) = self.config.frigate_url.clone()
            && let Some(review) = self.engine.stale_review(time, REVIEW_SILENCE)
        {
            self.checking = true;
            let (http, events) = (self.http.clone(), self.events.clone());
            async_runtime::spawn(async move {
                let ended = frigate::review_ended(&http, &base, &review)
                    .await
                    .unwrap_or(false);
                let _ = events.send(Event::Review(review, ended));
            });
        }
        self.serve_links().await;
        if time >= self.next_prune {
            self.next_prune = time + 3600;
            self.index.expire(time);
            let open = self.engine.open().map(|incident| incident.id.clone());
            if let Err(err) = self
                .store
                .prune(time, self.config.reports.keep_days, open.as_deref())
            {
                eprintln!("Ruru security agent: old incidents were not deleted: {err}");
            }
            let (reels, videos) = (&self.reels, &self.videos);
            let asked = |id: &str| {
                let made = videos.get(id);
                made.is_some_and(|(_, at)| time < at + KEPT)
            };
            if let Err(err) = self
                .store
                .trim_footage(MOST_FOOTAGE, |id| reels.is_making(id) || asked(id))
            {
                eprintln!("Ruru security agent: old footage was not deleted: {err}");
            }
        }
        self.drive();
        true
    }

    async fn serve_links(&mut self) {
        let wanted = if self.config.enabled {
            self.config.link_address.clone()
        } else {
            String::new()
        };
        if self.links.as_ref().is_some_and(|(at, _)| *at != wanted) {
            if let Some((_, task)) = self.links.take() {
                task.abort();
                let _ = task.await;
            }
            self.links_retry = Instant::now();
        }
        let Some(port) = links::port(&wanted) else {
            self.fault("links", None);
            return;
        };
        if self.links.is_some() || Instant::now() < self.links_retry {
            return;
        }
        match links::bind(port).await {
            Ok(listener) => {
                let task = async_runtime::spawn(links::serve(listener, self.index.clone()));
                self.links = Some((wanted, task));
                self.fault("links", None);
            }
            Err(err) => {
                self.links_retry = Instant::now() + LAYOUT_RETRY;
                self.fault(
                    "links",
                    Some(format!("Pictures cannot be served on port {port}: {err}")),
                );
            }
        }
    }

    async fn stop(mut self, events: &mut UnboundedReceiver<Event>) {
        self.stop_fetch();
        self.stop_filming();
        self.stop_asking();
        self.stop_writing();
        self.fall_silent();
        let deadline = Instant::now() + STOP_WAIT;
        while !self.sending.is_empty() || !self.reporting.is_empty() || self.mailing.is_some() {
            match tokio::time::timeout_at(deadline, events.recv()).await {
                Ok(Some(event)) => self.handle(event),
                _ => break,
            }
        }
        self.save();
        if self.close_link(false) {
            let deadline = Instant::now() + Duration::from_secs(2);
            while self.link.is_some() {
                match tokio::time::timeout_at(deadline, events.recv()).await {
                    Ok(Some(event @ (Event::Down(..) | Event::Acked(_)))) => self.handle(event),
                    Ok(Some(_)) => {}
                    _ => break,
                }
            }
            self.save();
        }
    }
}

fn asked_about(check: &Check) -> &[String] {
    match &check.subject {
        Subject::Camera(camera) => std::slice::from_ref(camera),
        Subject::Scan { cameras, .. } => cameras,
    }
}

fn shown_on(check: &Check, assessed: &Assessed) -> Vec<String> {
    match (&assessed.result.camera, &check.subject) {
        (Some(camera), _) | (None, Subject::Camera(camera)) => vec![camera.clone()],
        (None, Subject::Scan { cameras, .. }) => cameras.clone(),
    }
}

fn seen_on(incident: &super::incident::Incident, camera: &str, after: u64) -> Seen {
    let reviews = incident.reviews.values();
    let reviews: Vec<_> = reviews.filter(|review| review.camera == camera).collect();
    let mut moments: Vec<u64> = reviews
        .iter()
        .filter(|review| review.heard > after)
        .map(|review| review.moment() + 1)
        .collect();
    moments.sort_unstable_by(|a, b| b.cmp(a));
    moments.dedup();
    moments.truncate(MOMENTS);
    moments.reverse();
    let key = |review: &&super::incident::Review| {
        let new = review.heard > after;
        (new, !review.ended, review.alert, review.heard)
    };
    let newest = reviews.into_iter().max_by_key(key);
    newest
        .map(|review| Seen {
            started: review.moment(),
            moments,
            detections: review.detections.clone(),
        })
        .unwrap_or_default()
}

fn own_pictures(
    incident: &super::incident::Incident,
    camera: &str,
    moments: &[u64],
    now: u64,
) -> Vec<Still> {
    let Some(first) = moments.first() else {
        return Vec::new();
    };
    let away = |still: &Still| {
        let away = moments.iter().map(|at| still.shows.abs_diff(*at));
        away.min().unwrap_or_default()
    };
    let wanted = |still: &&Still| {
        still.camera == camera
            && !still.close
            && still.shows + 1 >= *first
            && still.shows + LATE <= now
            && now < still.shows + RECENT
            && !incident.is_asked(still)
    };
    let mut own: Vec<Still> = incident.stills.iter().filter(wanted).cloned().collect();
    own.sort_by_key(away);
    own.truncate(OWN_PICTURES);
    own
}

const CLEANED: &str = "#cleaned";

fn replaced() -> bool {
    std::env::current_exe().is_ok_and(|path| path.to_string_lossy().ends_with(" (deleted)"))
}

pub fn run(files: Files) -> Result<(), String> {
    let again = async_runtime::block_on(serve(files));
    super::spent::flush(Duration::from_secs(1));
    if again? {
        std::process::exit(RESTART);
    }
    Ok(())
}

async fn serve(files: Files) -> Result<bool, String> {
    let (sender, mut events) = unbounded_channel();
    let mut agent = Agent::open(files, sender)?;
    agent.fall_silent();
    let mut stop = signal(SignalKind::terminate()).map_err(|err| err.to_string())?;
    let mut ticker = tokio::time::interval(Duration::from_secs(1));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            Some(event) = events.recv() => {
                agent.handle(event);
                while let Ok(event) = events.try_recv() {
                    agent.handle(event);
                }
                agent.drive();
            }
            _ = ticker.tick() => {
                if !agent.tick().await {
                    agent.save();
                    agent.fall_silent();
                    setup::clear_status();
                    return Ok(false);
                }
                if replaced() {
                    agent.stop(&mut events).await;
                    return Ok(setup::starts_again().await);
                }
            }
            _ = stop.recv() => {
                agent.stop(&mut events).await;
                return Ok(false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::people::{Access, OWNER, Person};
    use crate::security::{
        Footage,
        frigate::{ReviewEvent, Stage},
        incident::{Kind, Verdict},
        store::TestDir,
        testing::{broker, broker_refusing, request, server},
        wire::Answer,
    };

    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0];
    const CONFIG: &str = r#"{"cameras":{"front_door":{},"yard":{}}}"#;

    fn review(stage: &str) -> String {
        json!({
            "type": stage,
            "after": {
                "id": "1718987129.308396-fqk5ka",
                "camera": "front_door",
                "severity": "alert",
                "data": { "objects": ["person"] },
            },
        })
        .to_string()
    }

    async fn within<T>(what: &str, work: impl Future<Output = Option<T>>) -> T {
        tokio::time::timeout(Duration::from_secs(10), work)
            .await
            .unwrap_or_else(|_| panic!("{what} did not come in 10 seconds"))
            .unwrap()
    }

    #[test]
    fn an_alert_reaches_gotify_and_home_assistant_with_its_picture() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let picture = [JPEG, &[7; 200 * 1024]].concat();
            let body = picture.clone();
            let (frigate, mut stills) = server(move |line| {
                if line.contains("/api/config") {
                    CONFIG.into()
                } else {
                    body.clone()
                }
            })
            .await;
            let (gotify, mut messages) = server(|_| b"{}".to_vec()).await;
            let (port, mut published, publish) = broker().await;
            let mut config = Config {
                enabled: true,
                connection: Some(Connection {
                    host: "127.0.0.1".into(),
                    port,
                    device_id: "0123456789ab".into(),
                    discovery_prefix: "homeassistant".into(),
                    frigate_prefix: "frigate".into(),
                    ..Connection::default()
                }),
                frigate_url: Some(frigate),
                gotify_url: gotify,
                gotify_token: "token".into(),
                ..Config::default()
            };
            files.save_config(&config).unwrap();
            files.set_active(true).unwrap();
            let agent = tokio::spawn(serve(files.clone()));

            let topic = |suffix: &str| format!("ruru/0123456789ab/security/{suffix}");
            let mut retained = BTreeMap::new();
            let mut hear = async |wanted: String, payload: Option<&[u8]>| {
                within(&wanted, async {
                    loop {
                        let (topic, seen, retain) = published.recv().await?;
                        if retain {
                            retained.insert(topic.clone(), seen.clone());
                        }
                        if topic == wanted && payload.is_none_or(|payload| payload == seen) {
                            return Some((seen, retain));
                        }
                    }
                })
                .await
            };
            hear(topic("availability"), Some(b"online")).await;
            publish
                .send(("frigate/reviews".into(), review("new")))
                .unwrap();
            hear(topic("incident/state"), Some(b"open")).await;
            let (seen, retain) = hear(topic("picture"), None).await;
            assert!(retain && seen == picture);
            let message = within("the alert", messages.recv()).await;
            assert!(message.contains("Alert at Front door"));
            assert!(message.contains("\"priority\":8"));

            let store = Store::open(files.incidents()).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            let saved = loop {
                let saved = store.load_all().unwrap().remove(0);
                if saved.messages[0].delivery == super::super::incident::Delivery::Sent {
                    break saved;
                }
                assert!(Instant::now() < deadline, "the delivery was not saved");
                tokio::time::sleep(Duration::from_millis(50)).await;
            };
            let mut resumed = Engine::resume(vec![saved], now());
            resumed.tick(now(), &[OWNER.into()]);
            assert!(resumed.open().is_some());
            assert!(resumed.start_send(OWNER, now()).is_none());

            publish
                .send((topic("command/analysis"), "OFF".into()))
                .unwrap();
            hear(topic("analysis/state"), Some(b"OFF")).await;
            assert!(!files.controls().unwrap().analysis);

            config.enabled = false;
            files.save_config(&config).unwrap();
            let discovery = "homeassistant/image/0123456789ab/incident_picture/config";
            hear(discovery.into(), Some(b"")).await;
            hear(topic("availability"), Some(b"")).await;
            assert!(retained.contains_key(&topic("picture")));
            for (topic, payload) in retained {
                assert!(payload.is_empty(), "{topic} was left behind");
            }
            let again = within("the end", async { agent.await.ok() }).await;
            assert_eq!(again, Ok(false));
            assert!(!files.active());
            assert!(messages.try_recv().is_err(), "one message only");
            let mut asked = Vec::new();
            while let Ok(request) = stills.try_recv() {
                asked.push(request.lines().next().unwrap_or_default().to_string());
            }
            assert!(
                asked
                    .iter()
                    .any(|line| line.contains("/front_door/latest.jpg"))
            );
            assert!(!asked.iter().any(|line| line.contains("clip")));
        });
    }

    #[test]
    fn a_high_threat_reaches_home_assistant_and_sounds_on_the_phone() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let (frigate, _stills) = server(|line| {
                if line.contains("/api/config") {
                    CONFIG.into()
                } else {
                    JPEG.into()
                }
            })
            .await;
            let answer = crate::security::testing::answer("yes", "high");
            let reply = json!({ "choices": [{ "message": { "content": answer.to_string() } }] })
                .to_string();
            let (ai, mut asked) = server(move |_| reply.clone().into_bytes()).await;
            let (gotify, mut messages) = server(|_| b"{}".to_vec()).await;
            let (port, mut published, publish) = broker().await;
            files
                .save_config(&Config {
                    enabled: true,
                    connection: Some(Connection {
                        host: "127.0.0.1".into(),
                        port,
                        device_id: "0123456789ab".into(),
                        discovery_prefix: "homeassistant".into(),
                        frigate_prefix: "frigate".into(),
                        ..Connection::default()
                    }),
                    frigate_url: Some(frigate),
                    gotify_url: gotify,
                    gotify_token: "token".into(),
                    ai: super::super::ai::Ai {
                        provider: super::super::Provider::Ollama,
                        model: "eyes-1".into(),
                        url: ai,
                        key: String::new(),
                    },
                    normal: Some("The gate squeaks.".into()),
                    ..Config::default()
                })
                .unwrap();
            let agent = tokio::spawn(serve(files.clone()));
            let mut hear = async |suffix: &str, wanted: &str| {
                let topic = format!("ruru/0123456789ab/security/{suffix}");
                within(suffix, async {
                    loop {
                        let (heard, payload, _) = published.recv().await?;
                        let payload = String::from_utf8_lossy(&payload).into_owned();
                        if heard == topic && payload.contains(wanted) {
                            return Some(());
                        }
                    }
                })
                .await;
            };
            hear("threat/state", "not assessed").await;
            hear("availability", "online").await;
            publish
                .send(("frigate/reviews".into(), review("new")))
                .unwrap();
            hear("assessments/state", "1").await;
            hear("threat/state", "high").await;
            hear("threat/attributes", "A person waits.").await;
            within("the announcement", async {
                loop {
                    let (topic, payload, retained) = published.recv().await?;
                    if topic == "ruru/0123456789ab/security/announcement" {
                        let said: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                        let message = said["message"].as_str().unwrap();
                        assert_eq!(
                            message,
                            "Seen on Front door. High threat. Person at the gate."
                        );
                        assert!(!retained);
                        return Some(());
                    }
                }
            })
            .await;
            let second = within("the assessment", messages.recv()).await;
            assert!(second.contains("High threat: Alert at Front door"));
            assert!(second.contains("\"priority\":8"));
            let asked = asked.recv().await.unwrap();
            assert!(asked.contains("The gate squeaks.") && asked.contains("data:image/jpeg"));
            agent.abort();
        });
    }

    struct Stand {
        dir: TestDir,
        files: Files,
        published: UnboundedReceiver<(String, Vec<u8>, bool)>,
        publish: UnboundedSender<(String, String)>,
        messages: UnboundedReceiver<String>,
        letters: UnboundedReceiver<String>,
        asked: UnboundedReceiver<String>,
    }

    async fn stand(answer: Option<serde_json::Value>) -> Stand {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let started = now() - 60;
        let (frigate, _) = server(move |line| {
            if line.contains("/api/config") {
                CONFIG.into()
            } else if line.contains("/api/review?") {
                json!([{
                    "id": "r", "camera": "yard", "start_time": started, "end_time": started + 20,
                    "severity": "alert", "data": { "objects": ["person"] },
                }])
                .to_string()
                .into_bytes()
            } else {
                JPEG.into()
            }
        })
        .await;
        let chosen = answer.is_some();
        let reply = json!({ "choices": [{ "message": { "content":
            answer.map(|answer| answer.to_string()) } }] })
        .to_string();
        let (ai, asked) = server(move |_| reply.clone().into_bytes()).await;
        let (gotify, messages) = server(|_| b"{}".to_vec()).await;
        let (mail, letters) = crate::security::testing::mail_server("250 taken").await;
        let (port, published, publish) = broker().await;
        files
            .save_config(&Config {
                enabled: true,
                connection: Some(Connection {
                    host: "127.0.0.1".into(),
                    port,
                    device_id: "0123456789ab".into(),
                    discovery_prefix: "homeassistant".into(),
                    frigate_prefix: "frigate".into(),
                    ..Connection::default()
                }),
                frigate_url: Some(frigate),
                gotify_url: gotify,
                gotify_token: "token".into(),
                link_address: String::new(),
                reports: crate::security::config::Reports {
                    ai: chosen.then(|| crate::security::ai::Ai {
                        provider: crate::security::Provider::Ollama,
                        model: "eyes-1".into(),
                        url: ai,
                        key: String::new(),
                    }),
                    email: true,
                    mail: crate::security::mail::Mail {
                        host: "127.0.0.1".into(),
                        port: mail,
                        security: crate::security::MailSecurity::None,
                        from: "ruru@home.local".into(),
                        to: vec!["me@home.local".into()],
                        ..Default::default()
                    },
                    ..Default::default()
                },
                ..Config::default()
            })
            .unwrap();
        Stand {
            dir,
            files,
            published,
            publish,
            messages,
            letters,
            asked,
        }
    }

    impl Stand {
        async fn hear(&mut self, suffix: &str, wanted: &str) -> Vec<u8> {
            let topic = format!("ruru/0123456789ab/security/{suffix}");
            within(suffix, async {
                loop {
                    let (heard, payload, _) = self.published.recv().await?;
                    if heard == topic && String::from_utf8_lossy(&payload).contains(wanted) {
                        return Some(payload);
                    }
                }
            })
            .await
        }

        async fn settled(&self) -> Report {
            let store = Store::open(self.files.incidents()).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let reports = store.reports().unwrap();
                if let [report] = &reports[..]
                    && report
                        .sends
                        .iter()
                        .all(|send| send.state == super::super::incident::Delivery::Sent)
                {
                    return report.clone();
                }
                assert!(Instant::now() < deadline, "not all sent: {reports:?}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }

    #[test]
    fn analyse_recent_events_reports_to_every_channel_without_an_alert() {
        async_runtime::block_on(async {
            let claim = json!([{ "text": "Someone walks past.", "cites": ["P1", "E1"] }]);
            let mut stand = stand(Some(json!({
                "threat": "low", "confidence": "high", "summary": claim,
                "observations": claim, "conclusions": claim, "uncertainties": [],
            })))
            .await;
            let agent = tokio::spawn(serve(stand.files.clone()));
            let options = "homeassistant/select/0123456789ab/cameras_to_analyse/config";
            within("the cameras", async {
                loop {
                    let (topic, payload, _) = stand.published.recv().await?;
                    if topic == options && String::from_utf8_lossy(&payload).contains("yard") {
                        return Some(());
                    }
                }
            })
            .await;
            let press = || {
                (
                    "ruru/0123456789ab/security/command/analyse".to_string(),
                    "PRESS".to_string(),
                )
            };
            stand.publish.send(press()).unwrap();
            stand.publish.send(press()).unwrap();
            stand
                .hear("report/state", "Low threat: Last 10 minutes at all cameras")
                .await;
            assert_eq!(stand.hear("report/picture", "").await, JPEG);
            let message = within("the report", stand.messages.recv()).await;
            assert!(message.contains("Report: Low threat") && message.contains("\"priority\":2"));
            let letter = within("the email", stand.letters.recv()).await;
            assert!(letter.contains("filename=\"report-"));
            let asked = stand.asked.recv().await.unwrap();
            assert!(asked.contains("Alert: Person") && asked.contains("data:image/jpeg"));

            let report = stand.settled().await;
            assert_eq!(report.stills.len(), 8, "four of each camera");
            assert!(stand.messages.try_recv().is_err(), "one message only");
            assert!(stand.asked.try_recv().is_err(), "asked once");

            crate::security::library::delete(&stand.files, &report.id).unwrap();
            stand.hear("report/state", "none").await;
            assert!(stand.hear("report/picture", "").await.is_empty());
            agent.abort();
            drop(stand.dir);
        });
    }

    fn still_agent(dir: &TestDir) -> (Agent, UnboundedReceiver<Event>) {
        let (sender, events) = unbounded_channel();
        let agent = Agent::open(Files::at(&dir.0), sender).unwrap();
        (agent, events)
    }

    fn respond(agent: &mut Agent, id: &str, response: Verdict) {
        agent.input(Input::Response(Answer {
            incident: id.into(),
            response,
        }));
        agent.save();
    }

    fn finished_report(id: &str, state: Delivery) -> Report {
        let mut report = crate::security::report::tests::finished();
        report.id = id.into();
        report.stills.clear();
        for send in &mut report.sends {
            send.state = state;
        }
        report
    }

    #[test]
    fn a_request_looks_first_at_the_nearest_camera_and_again_with_its_lead_up() {
        async_runtime::block_on(async {
            let mut stand = stand(None).await;
            let cameras = [
                "back", "bins", "braai", "drive", "front", "door", "garage", "gate",
            ];
            let layout: serde_json::Map<_, _> = cameras
                .iter()
                .map(|camera| ((*camera).into(), json!({})))
                .collect();
            let layout = json!({ "cameras": layout }).to_string();
            let early = std::cell::Cell::new(true);
            let (frigate, _) = server(move |line| {
                if line.contains("/api/config") {
                    return layout.clone().into_bytes();
                }
                if line.contains("/gate/recordings/") && early.replace(false) {
                    return b"not recorded yet".to_vec();
                }
                JPEG.into()
            })
            .await;
            let reply = json!({ "choices": [{ "message": { "content":
                crate::security::testing::answer("no", "none").to_string() } }] })
            .to_string();
            let (ai, mut asked) = server(move |_| reply.clone().into_bytes()).await;
            let mut config = stand.files.config().unwrap();
            config.frigate_url = Some(frigate);
            config.ai = home_config().ai;
            config.ai.url = ai;
            stand.files.save_config(&config).unwrap();
            let memory = Memory {
                analysis_since: Some(now() - 3600),
                ..Memory::default()
            };
            stand.files.save_memory(&memory).unwrap();
            let agent = tokio::spawn(serve(stand.files.clone()));
            stand.hear("cameras/attributes", "\"near\"").await;
            stand.hear("availability", "online").await;
            let request = json!({
                "cameras": cameras, "near": ["gate"], "minutes": 10, "reason": "Gate beam",
            });
            let topic = "ruru/0123456789ab/security/request";
            stand
                .publish
                .send((topic.into(), request.to_string()))
                .unwrap();
            let mut pictures = Vec::new();
            for turn in ["the first look", "the second", "the third", "the lead-up"] {
                let question = within(turn, asked.recv()).await;
                let shown: Vec<String> = question
                    .split("Picture ")
                    .skip(1)
                    .filter_map(|rest| Some(rest.split_once(": ")?.1.split(" at ").next()?.into()))
                    .collect();
                pictures.push(shown);
            }
            assert!(pictures[0].len() > 2);
            for near in [&pictures[0], &pictures[3]] {
                assert!(near.iter().all(|camera| camera == "Gate"), "{near:?}");
            }
            for far in &pictures[1..3] {
                assert!(!far.is_empty() && !far.contains(&"Gate".into()), "{far:?}");
            }
            assert!(pictures[3].len() > pictures[0].len());
            agent.abort();
        });
    }

    async fn film_until(
        agent: &mut Agent,
        events: &mut UnboundedReceiver<Event>,
        done: impl Fn(&Agent) -> bool,
    ) {
        while !done(agent) {
            agent.film(now());
            let event = within("the footage", events.recv()).await;
            agent.handle(event);
        }
    }

    #[tokio::test]
    async fn an_open_incident_gets_its_video_and_a_restart_finishes_it() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let at = now() - 70;
        let (base, mut asked) = footage::tests::frigate(at).await;
        let mut config = Config {
            enabled: true,
            frigate_url: Some(base),
            ..Config::default()
        };
        files.save_config(&config).unwrap();
        let (mut agent, mut events) = still_agent(&dir);
        agent
            .engine
            .request(&["gate".into()], &request("Beam"), at + 6, || {
                format!("{at}-ab")
            });
        let event = |stage| ReviewEvent {
            id: format!("{}.5-a", at + 6),
            camera: "gate".into(),
            severity: Severity::Alert,
            stage,
            objects: vec!["person".into()],
            detections: Vec::new(),
        };
        let id = String::new;
        agent.engine.review(event(Stage::New), at + 6, id);
        agent.save();
        agent.film(now());
        assert!(agent.filming.is_none(), "nobody could watch it");
        config.remote_address = "https://ruru.example.net".into();
        files.save_config(&config).unwrap();
        agent.config = config;
        let id = format!("{at}-ab");
        let store = Store::open(files.incidents()).unwrap();
        let made = |_: &Agent| store.footage(&id).is_ok();
        film_until(&mut agent, &mut events, made).await;
        let first = store.footage(&id).unwrap();
        assert!(first.more && agent.saved);
        assert_eq!(first.pieces[0].from, (at + 1) * 1000);
        drop(agent);

        let mut incident = store.load(&id).unwrap();
        incident.ended = Some(now() - 1);
        store.save(&incident).unwrap();
        let (mut agent, mut events) = still_agent(&dir);
        assert!(agent.reels.is_making(&id));
        let done = |agent: &Agent| !agent.reels.is_making(&id);
        film_until(&mut agent, &mut events, |agent| {
            done(agent) || store.footage(&id).is_ok_and(|footage| !footage.more)
        })
        .await;
        let whole = store.footage(&id).unwrap();
        assert!(whole.number > first.number && whole.length >= first.length);
        while let Ok(line) = asked.try_recv() {
            let line = line.lines().next().unwrap().to_string();
            assert!(!line.contains("latest"), "{line}");
        }
        let (agent, _events) = still_agent(&dir);
        assert!(!agent.reels.is_making(&id), "it is finished");
    }

    #[tokio::test]
    async fn an_old_incident_gets_its_video_when_someone_asks() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let at = now() - 90_000;
        let (base, _asked) = footage::tests::frigate(at).await;
        let store = Store::open(files.incidents()).unwrap();
        let old = |after: u64| {
            let mut engine = Engine::default();
            let id = Store::new_id(at + after);
            let beam = request("Beam");
            engine.request(&["gate".into()], &beam, at + after, || id.clone());
            let mut incident = engine.take_changed().remove(0);
            incident.ended = Some(at + after + 60);
            store.save(&incident).unwrap();
            id
        };
        let (kept, gone) = (old(6), old(5000));
        let config = Config {
            enabled: true,
            remote_address: "https://ruru.example.net".into(),
            frigate_url: Some(base),
            ..Config::default()
        };
        files.save_config(&config).unwrap();
        let (mut agent, mut events) = still_agent(&dir);
        agent.film(now());
        assert!(agent.filming.is_none(), "not unless someone asks");
        let shown = |id: &str| files.live_now().video(id, now());
        for id in [&kept, &gone] {
            agent.make_video(id, now());
        }
        agent.tell(now());
        assert_eq!(shown(&kept), Some(Video::Making));
        let over = |agent: &Agent| agent.videos.len() == 2;
        while !over(&agent) {
            agent.film(now());
            if agent.filming.is_some() {
                let event = within("the footage", events.recv()).await;
                agent.handle(event);
            }
        }
        agent.tell(now());
        assert_eq!(shown(&kept), Some(Video::Partial), "a part was blank");
        assert_eq!(shown(&gone), Some(Video::Gone));
        let made = store.footage(&kept).unwrap();
        assert!(!made.more && made.length > 0);
        assert!(store.footage(&gone).is_err());
        agent.make_video(&kept, now());
        assert_eq!(store.footage(&kept).unwrap(), made, "it plays on");
        agent.videos.remove(&kept);
        while !over(&agent) {
            agent.film(now());
            if agent.filming.is_some() {
                let event = within("the footage", events.recv()).await;
                agent.handle(event);
            }
        }
        let again = store.footage(&kept).unwrap();
        assert!(again.number > made.number && again.length == made.length);
        let cut_off = Footage { more: true, ..made };
        store.list_footage(&kept, &cut_off).unwrap();
        let (again, _events) = still_agent(&dir);
        assert!(again.reels.is_making(&kept), "a restart goes on with it");
        store.delete(&kept).unwrap();
        agent.follow_deletions();
        assert!(!agent.videos.contains_key(&kept));
        agent.make_video(&kept, now());
        agent.config.remote_address.clear();
        agent.make_video(&gone, now());
        assert_eq!(agent.reels.ended().count(), 0);
    }

    #[tokio::test]
    async fn deleting_an_incident_stops_the_work_on_its_video() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut incident = crate::security::report::tests::incident();
        incident.id = format!("{}-ab", now() - 50);
        incident.ended = Some(now() - 10);
        let store = Store::open(files.incidents()).unwrap();
        store.save(&incident).unwrap();
        let config = Config {
            enabled: true,
            remote_address: "https://ruru.example.net".into(),
            frigate_url: Some("http://127.0.0.1:9".into()),
            ..Config::default()
        };
        files.save_config(&config).unwrap();
        let (mut agent, _events) = still_agent(&dir);
        agent.film(now());
        assert!(agent.filming.is_some());
        store.delete(&incident.id).unwrap();
        agent.follow_deletions();
        assert!(agent.filming.is_none() && !agent.reels.is_making(&incident.id));
    }

    #[test]
    fn a_response_after_the_report_is_kept_with_the_incident() {
        for state in [Delivery::Sent, Delivery::Waiting] {
            let dir = TestDir::new();
            let store = Store::open(Files::at(&dir.0).incidents()).unwrap();
            let mut incident = crate::security::report::tests::incident();
            incident.id = Store::new_id(now());
            incident.stills.clear();
            incident.responses.clear();
            let id = incident.id.clone();
            store.save(&incident).unwrap();
            let mut report = finished_report(&id, state);
            report.responses.clear();
            store.begin_report(&report).unwrap();

            let (mut agent, _events) = still_agent(&dir);
            agent.save();
            assert!(agent.reporter.last().unwrap().responses.is_empty());
            respond(&mut agent, &id, Verdict::Dismissed);
            let given = |report: &Report| -> Vec<_> {
                let responses = report.responses.iter();
                responses.map(|response| response.response).collect()
            };
            assert_eq!(given(agent.reporter.last().unwrap()), [Verdict::Dismissed]);
            assert!(!agent.faults.contains_key("request"));
            assert_eq!(store.load(&id).unwrap().responses.len(), 1);

            drop(agent);
            let (mut agent, _events) = still_agent(&dir);
            assert_eq!(given(agent.reporter.last().unwrap()), [Verdict::Dismissed]);
            respond(&mut agent, &id, Verdict::Confirmed);
            assert_eq!(
                given(&store.load_report(&id).unwrap()),
                [Verdict::Dismissed, Verdict::Confirmed]
            );
        }
    }

    #[test]
    fn a_response_to_a_report_on_recent_events_is_kept_with_the_report() {
        for state in [Delivery::Sent, Delivery::Waiting] {
            let dir = TestDir::new();
            let store = Store::open(Files::at(&dir.0).incidents()).unwrap();
            let id = Store::new_id(now());
            let mut report = finished_report(&id, state);
            report.responses.clear();
            store.begin_report(&report).unwrap();
            let (mut agent, _events) = still_agent(&dir);
            agent.save();
            respond(&mut agent, &id, Verdict::Confirmed);
            assert_eq!(agent.reporter.last().unwrap().responses.len(), 1);
            assert_eq!(store.load_report(&id).unwrap().responses.len(), 1);
            assert!(!agent.faults.contains_key("request"));

            crate::security::library::delete(&agent.files, &id).unwrap();
            agent.follow_deletions();
            respond(&mut agent, &id, Verdict::Confirmed);
            assert!(agent.faults.contains_key("request"), "it is gone");
            assert!(!store.has(&id), "and stays gone");
        }
    }

    #[test]
    fn a_still_does_not_bring_back_a_deleted_report() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let (mut agent, _events) = still_agent(&dir);
            let id = Store::new_id(now());
            let report = Report::on_recent(id.clone(), "x", vec!["yard".into()], 10, &[], now());
            agent.store.begin_report(&report).unwrap();
            agent.reporter.add(report);
            agent.reporter.events(&id, Ok(Vec::new()), Vec::new());
            let (_, shot) = agent.reporter.next_shot().unwrap();
            agent.fetch = Some(Fetch {
                sequence: 1,
                incident: id.clone(),
                shot,
                task: async_runtime::spawn(async {}),
            });
            crate::security::library::delete(&agent.files, &id).unwrap();
            agent.follow_deletions();
            agent.handle(Event::Shot(1, Ok(JPEG.into())));
            assert!(agent.fetch.is_none() && !agent.store.has(&id));
        });
    }

    #[test]
    fn a_report_gets_its_turn_while_an_open_incident_retries_a_failing_ai() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            files
                .save_config(&Config {
                    enabled: true,
                    ai: crate::security::ai::Ai {
                        provider: crate::security::Provider::Ollama,
                        model: "eyes-1".into(),
                        url: "http://127.0.0.1:1".into(),
                        key: String::new(),
                    },
                    ..Config::default()
                })
                .unwrap();
            let (sender, mut events) = unbounded_channel();
            let mut agent = Agent::open(files, sender).unwrap();
            let start = now();
            let id = Store::new_id(start);
            let request = request("Gate beam");
            agent
                .engine
                .request(&["yard".into()], &request, start, || id.clone());
            while let Some((_, shot)) = agent.engine.next_shot(now()) {
                let still = Still {
                    token: agent.store.save_still(&id, JPEG).unwrap(),
                    camera: "yard".into(),
                    shows: shot.at.unwrap_or(start),
                    saved: start,
                    close: false,
                };
                agent.engine.shot_saved(&id, &shot, still);
            }
            agent.engine.tick(start, &[]);
            agent.engine.take_changed();
            agent.checks.follow(agent.engine.open());
            let mut checked = crate::security::report::tests::finished();
            checked.id = Store::new_id(start - 9);
            let draft = checked.written.take().unwrap();
            agent.reporter.add(checked.clone());
            agent
                .reporter
                .events(&checked.id, Ok(Vec::new()), Vec::new());
            agent.writing = Some(Asking {
                sequence: 1,
                incident: checked.id,
                pictures: 0,
                what: What::Writing,
                check: None,
                task: async_runtime::spawn(std::future::pending()),
            });
            agent.handle(Event::Drafted(1, Progress::Checking(Box::new(draft))));
            agent.start_checks(start);
            assert!(agent.writing.is_none(), "a new incident goes first");
            assert!(agent.reporter.last().unwrap().written.is_some());

            let mut report = crate::security::report::tests::finished();
            report.written = None;
            report.stills.clear();
            let waiting = report.id.clone();
            agent.reporter.add(report);
            agent.reporter.events(&waiting, Ok(Vec::new()), Vec::new());

            agent.start_checks(start);
            agent.start_writing(start);
            assert!(agent.asking.len() == 1 && agent.writing.is_none());
            while !agent.asking.is_empty() {
                let event = within("the failure", events.recv()).await;
                agent.handle(event);
            }
            assert!(agent.asking.is_empty() && agent.faults.contains_key("ai"));

            assert!(agent.due(start + 50).is_empty());
            assert_eq!(agent.due(start + 80).len(), 1);
            agent.start_checks(start + 80);
            agent.start_writing(start + 80);
            assert!(agent.asking.is_empty() && agent.writing.is_some());
            agent.start_checks(start + 81);
            assert!(agent.writing.is_some(), "it is not interrupted either");
            let written = within("the report", events.recv()).await;
            agent.handle(written);
            assert_eq!(agent.reporter.last().unwrap().level(), "Not assessed");
            agent.start_checks(start + 82);
            assert!(!agent.asking.is_empty(), "then the live one again");
        });
    }

    #[test]
    fn browsers_can_follow_an_incident_from_its_first_picture_to_its_report() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let said = json!({ "choices": [{ "delta": {
                "content": crate::security::report::tests::ANSWER } }] });
            let (ai, _asked) =
                server(move |_| format!("data: {said}\n\ndata: [DONE]\n\n").into_bytes()).await;
            files
                .save_config(&Config {
                    enabled: true,
                    frigate_url: Some("http://127.0.0.1:1".into()),
                    reports: crate::security::config::Reports {
                        ai: Some(crate::security::ai::Ai {
                            provider: crate::security::Provider::Ollama,
                            model: "eyes-1".into(),
                            url: ai,
                            key: String::new(),
                        }),
                        ..Default::default()
                    },
                    ..Config::default()
                })
                .unwrap();
            let (sender, mut events) = unbounded_channel();
            let mut agent = Agent::open(files.clone(), sender).unwrap();
            let start = now();
            let id = Store::new_id(start);
            let what = |id: &str| {
                let doing = files.live_now().doing(id, now());
                doing.map(|doing| (doing.what, doing.pictures))
            };
            let request = request("Gate beam");
            let cameras = ["yard".to_string()];
            agent
                .engine
                .request(&cameras, &request, start, || id.clone());
            agent.tell(start);
            assert_eq!(what(&id), Some((What::Pictures, 0)));
            let (_, shot) = agent.engine.next_shot(now()).unwrap();
            let still = Still {
                token: agent.store.save_still(&id, JPEG).unwrap(),
                camera: "yard".into(),
                shows: start,
                saved: start,
                close: false,
            };
            agent.engine.shot_saved(&id, &shot, still);
            agent.tell(start);
            assert_eq!(what(&id), None, "it has a picture");

            let mut report = crate::security::report::tests::finished();
            let findings = report.written.take().unwrap().findings.unwrap();
            for still in &mut report.stills {
                still.token = agent.store.save_still(&report.id, JPEG).unwrap();
            }
            let (writing, pictures) = (report.id.clone(), report.stills.len());
            report.events.retain(|event| event.camera.is_empty());
            agent.reporter.add(report);
            agent.tell(start);
            assert_eq!(what(&writing), Some((What::Events, 0)));
            agent.reporter.events(
                &writing,
                Ok(vec![PastReview {
                    camera: "yard".into(),
                    started: 1002,
                    ended: Some(1022),
                    severity: Severity::Alert,
                    objects: Vec::new(),
                }]),
                Vec::new(),
            );
            agent.start_writing(start);
            agent.tell(start);
            assert_eq!(what(&writing), Some((What::Writing, pictures)));
            let drafted = within("the draft", events.recv()).await;
            agent.handle(drafted);
            agent.tell(start);
            let live = files.live_now();
            let draft = live.draft(&writing).unwrap();
            assert_eq!(draft.observations, findings.observations);
            let written = within("the report", events.recv()).await;
            agent.handle(written);
            assert_eq!(agent.reporter.last().unwrap().level(), "High threat");
            agent.save();
            agent.tell(start);
            assert_eq!(what(&writing), None);
            assert!(files.live_now().draft(&writing).is_none());

            agent.reporter.add({
                let mut next = crate::security::report::tests::finished();
                next.written = None;
                next
            });
            agent.tell(start);
            assert!(what(&writing).is_some());
            agent.fall_silent();
            assert_eq!(what(&writing), None);
        });
    }

    #[test]
    fn with_a_remote_address_the_end_and_its_report_are_one_brief_message() {
        async_runtime::block_on(async {
            let claim = json!([{ "text": "Someone climbs the gate.", "cites": ["P1"] }]);
            let mut stand = stand(Some(json!({
                "threat": "high", "confidence": "high", "summary": claim,
                "observations": claim, "conclusions": claim,
                "uncertainties": ["It is not clear whether they left."],
            })))
            .await;
            let mut config = stand.files.config().unwrap();
            config.remote_address = "https://ruru.example.net".into();
            config.link_key = "key".into();
            stand.files.save_config(&config).unwrap();
            let mut engine = Engine::default();
            let request = request("Gate beam");
            let id = Store::new_id(now() - 300);
            engine.request(&["yard".into()], &request, now() - 300, || id.clone());
            let store = Store::open(stand.files.incidents()).unwrap();
            store.save(&engine.take_changed()[0]).unwrap();
            let agent = tokio::spawn(serve(stand.files.clone()));
            let mut sent = Vec::new();
            for _ in 0..2 {
                let message = within("a message", stand.messages.recv()).await;
                let body = message.split("\r\n\r\n").nth(1).unwrap();
                let body: serde_json::Value = serde_json::from_str(body).unwrap();
                assert_eq!(
                    body["extras"]["client::notification"]["click"]["url"],
                    format!(
                        "https://ruru.example.net/incidents/{id}#{}",
                        link_code("key", OWNER, &id)
                    )
                );
                sent.push(body);
            }
            assert_eq!(sent[0]["title"], "Gate beam");
            assert_eq!(sent[1]["title"], "Ended: someone climbs the gate");
            let end = sent[1]["message"].as_str().unwrap();
            assert!(end.starts_with("High threat, "), "{end}");
            assert!(
                end.contains(
                    "on Yard. Someone climbs the gate. It is not clear whether they left."
                )
            );
            let letter = within("the email", stand.letters.recv()).await;
            assert!(letter.contains("filename=\"report-"));
            assert!(stand.messages.try_recv().is_err());
            let gotify = Channel::Gotify as usize;
            let report = store.load_report(&id).unwrap();
            assert_eq!(report.sends[gotify].state, Delivery::Dropped);

            stand
                .files
                .leave_response(crate::security::config::Given {
                    incident: id.clone(),
                    response: Response {
                        response: Verdict::Dismissed,
                        at: now(),
                        by: Some("Sam".into()),
                    },
                })
                .unwrap();
            stand.hear("report/attributes", "dismissed").await;
            assert_eq!(store.load(&id).unwrap().responses.len(), 1);
            let earlier = Response {
                response: Verdict::Confirmed,
                at: now() - 60,
                by: None,
            };
            let left = crate::security::config::Given {
                incident: id.clone(),
                response: earlier,
            };
            stand.files.leave_response(left).unwrap();
            within("the earlier answer", async {
                while store.load(&id).unwrap().responses.len() < 2 {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                Some(())
            })
            .await;
            let kept = store.load(&id).unwrap().responses;
            assert_eq!(kept[1].response, Verdict::Dismissed);
            agent.abort();
        });
    }

    fn person(id: &str, name: &str, url: &str) -> Person {
        Person {
            id: id.into(),
            name: name.into(),
            access: Access::Incidents,
            gotify: Some(Gotify {
                url: url.into(),
                token: "token".into(),
            }),
        }
    }

    fn save_people(dir: &TestDir, people: &[Person]) {
        let text = serde_json::to_string(people).unwrap();
        fs::write(dir.0.join(crate::people::FILE), text).unwrap();
    }

    #[test]
    fn one_gotify_failing_delays_nobody_else_and_is_named() {
        async_runtime::block_on(async {
            let mut stand = stand(None).await;
            let mut config = stand.files.config().unwrap();
            config.remote_address = "https://ruru.example.net".into();
            config.link_key = "key".into();
            stand.files.save_config(&config).unwrap();
            let silent = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let silent = format!("http://{}", silent.local_addr().unwrap());
            let dead = "http://127.0.0.1:1";
            save_people(
                &stand.dir,
                &[
                    person("kim", "Kim", dead),
                    person("lee", "Lee", &silent),
                    person("sam", "Sam", &config.gotify_url),
                ],
            );
            let agent = tokio::spawn(serve(stand.files.clone()));
            stand.hear("availability", "online").await;
            stand
                .publish
                .send(("frigate/reviews".into(), review("new")))
                .unwrap();
            let message = within("Sam's alert", stand.messages.recv()).await;
            let store = Store::open(stand.files.incidents()).unwrap();
            let id = store.load_all().unwrap().remove(0).id;
            assert!(message.contains(&link_code("key", "sam", &id)));
            assert!(!message.contains(&link_code("key", "kim", &id)));
            assert!(!message.contains("Sam"), "no names");
            stand
                .hear("fault/attributes", "Messages do not reach Kim.")
                .await;
            agent.abort();
        });
    }

    #[test]
    fn someone_removed_loses_what_waits_and_their_fault() {
        let dir = TestDir::new();
        let dead = "http://127.0.0.1:1";
        let both = [person("kim", "Kim", dead), person("sam", "Sam", dead)];
        save_people(&dir, &both);
        let (mut agent, _events) = still_agent(&dir);
        let request = request("Gate beam");
        agent
            .engine
            .request(&["yard".into()], &request, 1000, || "1000-ab".into());
        let ids = |agent: &Agent| -> Vec<_> {
            let receivers = agent.receivers().into_iter();
            receivers.map(|(id, _)| id).collect()
        };
        agent.engine.tick(1010, &ids(&agent));
        for person in ["kim", "sam"] {
            let (id, index, _) = agent.engine.start_send(person, 1010).unwrap();
            agent.sending.insert(person.into(), (id, index));
            agent.handle(Event::Delivered(person.into(), Err("No answer.".into())));
        }
        assert_eq!(
            agent.problems(),
            [
                "Messages do not reach Kim. No answer.",
                "Messages do not reach Sam. No answer."
            ]
        );
        save_people(&dir, &both[1..]);
        agent.follow_people();
        assert_eq!(ids(&agent), ["sam"]);
        assert_eq!(agent.problems().len(), 1);
        agent.engine.tick(1011, &ids(&agent));
        assert!(agent.engine.start_send("kim", now() + 60).is_none());
        assert!(agent.engine.start_send("sam", now() + 60).is_some());

        save_people(&dir, &[person("sam", "Sam", "http://127.0.0.1:2")]);
        agent.follow_people();
        assert!(agent.problems().is_empty());
        fs::write(dir.0.join(crate::people::FILE), "nonsense").unwrap();
        agent.follow_people();
        assert_eq!(ids(&agent), ["sam"]);
        assert!(agent.faults.contains_key("people"));
    }

    #[test]
    fn what_waits_is_held_while_the_people_cannot_be_read() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let config = Config {
            enabled: true,
            ..Config::default()
        };
        files.save_config(&config).unwrap();
        let sam = [person("sam", "Sam", "http://127.0.0.1:1")];
        let start = now();
        let mut engine = Engine::default();
        let request = request("Gate beam");
        engine.request(&["yard".into()], &request, start - 10, || {
            Store::new_id(start - 10)
        });
        engine.tick(start, &["sam".into()]);
        let store = Store::open(files.incidents()).unwrap();
        store.save(&engine.take_changed()[0]).unwrap();
        let id = Store::new_id(start);
        let mut report = finished_report(&id, Delivery::Dropped);
        report.created = start;
        report.sends[Channel::Gotify as usize].state = Delivery::Waiting;
        report.people = Some(crate::security::post::Post::to(&["sam".into()]));
        store.begin_report(&report).unwrap();

        fs::write(dir.0.join(crate::people::FILE), "nonsense").unwrap();
        async_runtime::block_on(async {
            let (mut agent, _events) = still_agent(&dir);
            agent.follow_people();
            agent.drive();
            assert!(agent.faults.contains_key("people"));
            assert!(agent.sending.is_empty() && agent.reporting.is_empty());
            let saved = store.load_report(&id).unwrap();
            assert!(saved.people.unwrap().waits_for("sam"));
            save_people(&dir, &sam);
            agent.follow_people();
            agent.drive();
            assert!(agent.sending.contains_key("sam"));
            assert!(agent.reporting.contains_key("sam"));
        });
    }

    #[test]
    fn an_incident_that_ends_is_reported_even_without_an_ai() {
        async_runtime::block_on(async {
            let mut stand = stand(None).await;
            let mut engine = Engine::default();
            let request = request("Gate beam");
            engine.request(&["yard".into()], &request, now() - 300, || {
                Store::new_id(now() - 300)
            });
            let store = Store::open(stand.files.incidents()).unwrap();
            store.save(&engine.take_changed()[0]).unwrap();
            let agent = tokio::spawn(serve(stand.files.clone()));
            stand.hear("report/state", "Not assessed: Gate beam").await;
            let mut titles = Vec::new();
            for _ in 0..3 {
                let message = within("a message", stand.messages.recv()).await;
                let body = message.split("\r\n\r\n").nth(1).unwrap();
                let body: serde_json::Value = serde_json::from_str(body).unwrap();
                titles.push(body["title"].as_str().unwrap().to_string());
            }
            assert_eq!(
                titles,
                [
                    "Gate beam",
                    "Ended: Gate beam",
                    "Report: Not assessed: Gate beam"
                ]
            );
            let letter = within("the email", stand.letters.recv()).await;
            assert!(letter.contains("No AI is chosen for reports."));
            let report = stand.settled().await;
            assert_eq!(report.stills.len(), 4);
            assert!(
                report
                    .events
                    .iter()
                    .any(|event| event.what == "Alert: Person")
            );

            let mut config = stand.files.config().unwrap();
            config.enabled = false;
            stand.files.save_config(&config).unwrap();
            let again = within("the end", async { agent.await.ok() }).await;
            assert_eq!(again, Ok(false));
            let mut left = BTreeMap::new();
            while let Ok((topic, payload, _)) = stand.published.try_recv() {
                left.insert(topic, payload);
            }
            for topic in [
                "ruru/0123456789ab/security/report/state",
                "ruru/0123456789ab/security/report/attributes",
                "ruru/0123456789ab/security/report/picture",
                "homeassistant/sensor/0123456789ab/last_report/config",
                "homeassistant/image/0123456789ab/last_report_picture/config",
            ] {
                assert_eq!(left.get(topic), Some(&Vec::new()), "{topic}");
            }

            let mut reporter = Reporter::resume(vec![report]);
            reporter.tick(now(), |_| false, &[OWNER.into()]);
            assert!(reporter.start_send(OWNER, now(), |_| false).is_none());
            assert!(reporter.wants_picture().is_none());
        });
    }

    #[test]
    fn a_second_ai_checks_a_report_on_what_frigate_followed() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            let (ended, begun) = (now() - 200, now() - 260);
            let (frigate, mut fetched) = server(move |line| {
                if line.contains("/api/config") {
                    CONFIG.into()
                } else if line.contains("/api/review?") {
                    b"[]".to_vec()
                } else if line.contains("/api/events?") {
                    json!([{
                        "id": "9.a", "camera": "yard", "label": "person",
                        "start_time": begun, "end_time": ended,
                        "data": { "max_severity": "alert", "snapshot_frame_time": begun + 9 },
                    }])
                    .to_string()
                    .into_bytes()
                } else {
                    JPEG.into()
                }
            })
            .await;
            let mut engine = Engine::default();
            let request = request("Gate beam");
            let id = Store::new_id(begun);
            engine.request(&["yard".into()], &request, begun, || id.clone());
            let mut incident = engine.take_changed().remove(0);
            incident.ended = Some(ended);
            let store = Store::open(files.incidents()).unwrap();
            store.save(&incident).unwrap();
            let mut report = Report::of_incident(&incident, ended);
            store.begin_report(&report).unwrap();
            report.stills.push(Still {
                token: String::new(),
                camera: "yard".into(),
                shows: begun + 9,
                saved: 0,
                close: false,
            });
            let review = crate::security::review::tests::answer(&report).to_string();
            let answers = [crate::security::report::tests::ANSWER.to_string(), review];
            let turn = std::sync::atomic::AtomicUsize::new(0);
            let (ai, mut asked) = server(move |_| {
                let turn = turn.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let said = answers.get(turn).cloned().unwrap_or_default();
                json!({ "choices": [{ "message": { "content": said.replace("P2", "C1") } }] })
                    .to_string()
                    .into_bytes()
            })
            .await;
            files
                .save_config(&Config {
                    enabled: true,
                    frigate_url: Some(frigate),
                    ai: crate::security::ai::Ai {
                        provider: crate::security::Provider::Ollama,
                        model: "eyes-1".into(),
                        url: ai,
                        key: String::new(),
                    },
                    reports: crate::security::config::Reports {
                        reviewer: Some("eyes-2".into()),
                        ..Default::default()
                    },
                    ..Config::default()
                })
                .unwrap();
            let (sender, mut events) = unbounded_channel();
            let mut agent = Agent::open(files.clone(), sender).unwrap();
            let mut checking = false;
            while agent.reporter.last().is_none() {
                agent.start_fetch();
                agent.drive_reports(now(), &[], &[]);
                let event = within("a step of the report", events.recv()).await;
                agent.handle(event);
                let doing = agent.doing();
                checking |= doing
                    .get(&id)
                    .is_some_and(|(what, _)| *what == What::Checking);
            }
            assert!(checking, "the page can say so");
            let report = agent.reporter.last().unwrap();
            let written = report.written.as_ref().unwrap();
            assert_eq!(written.model, "Ollama (eyes-1)");
            assert_eq!(written.reviewer, "Ollama (eyes-2)");
            assert_eq!(report.heading(), "Person forced the gate");
            assert_eq!(report.level(), "Medium threat");
            let closeup = report.tracks[0].closeup.as_ref().unwrap();
            let actor = &written.diagram.as_ref().unwrap().actors[0];
            assert_eq!(actor.picture.as_ref(), Some(&closeup.token));
            assert_eq!(report.stills.len(), 1, "the moment Frigate saw best");
            let (draft, review) = (asked.recv().await.unwrap(), asked.recv().await.unwrap());
            assert!(draft.contains("C1: close-up from Yard") && !draft.contains("eyes-2"));
            assert!(review.contains("eyes-2") && review.contains("The draft to check"));
            assert_eq!(assess::count(&files, now()), 2, "both count");
            let mut lines = String::new();
            while let Ok(request) = fetched.try_recv() {
                lines.push_str(request.lines().next().unwrap());
            }
            assert!(lines.contains("/api/events/9.a/snapshot.jpg?crop=1"));
        });
    }

    fn home_config() -> Config {
        Config {
            enabled: true,
            ai: crate::security::ai::Ai {
                provider: crate::security::Provider::Ollama,
                model: "eyes-1".into(),
                url: "http://127.0.0.1:1".into(),
                key: String::new(),
            },
            home: home::Home {
                url: "http://127.0.0.1:1".into(),
                token: "good".into(),
                alarm: "alarm_control_panel.home".into(),
                cameras: vec!["gate".into(), "yard".into()],
                ..home::Home::default()
            },
            ..Config::default()
        }
    }

    fn guarding(dir: &TestDir) -> (Agent, UnboundedReceiver<Event>) {
        Files::at(&dir.0).save_config(&home_config()).unwrap();
        still_agent(dir)
    }

    fn alarm(state: &str) -> Heard {
        Heard::States(json!({ "c": { "alarm_control_panel.home": { "+": { "s": state } } } }))
    }

    fn alert(id: &str, camera: &str, object: &str) -> Input {
        Input::Review(frigate::ReviewEvent {
            id: id.into(),
            camera: camera.into(),
            severity: Severity::Alert,
            stage: frigate::Stage::New,
            objects: vec![object.into()],
            detections: Vec::new(),
        })
    }

    fn answered(person: super::super::Seen) -> Checked {
        let mut result = Assessment::failed(now(), "why".into(), "AI".into());
        result.threat = Some(super::super::Threat::Low);
        result.title = "Person at the gate".into();
        result.sighting = Some(super::super::Sighting {
            person,
            person_where: super::super::Place::AtGate,
            vehicle: super::super::Seen::No,
            vehicle_where: super::super::Place::Nowhere,
            vehicle_moving: super::super::Seen::No,
        });
        Checked {
            result: Ok(Assessed {
                about: None,
                result,
                evidence: String::new(),
                stills: Vec::new(),
            }),
            package: None,
        }
    }

    fn detected(agent: &Agent, at: u64) -> bool {
        agent.on_guard() && agent.threatened.as_ref().is_some_and(|t| at < t.until)
    }

    fn next_check(agent: &mut Agent, at: u64) -> Check {
        agent.checks.follow(agent.engine.open());
        agent.checks.since = agent.on_guard_since();
        let check = agent.due(at).remove(0);
        agent.checks.begun(&check, at);
        check
    }

    #[test]
    fn while_armed_alerts_are_checked_even_with_analysis_off() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.controls.analysis = false;
        agent.input(alert("1.a", "gate", "person"));
        for state in ["disarmed", "arming"] {
            agent.heard_home(alarm(state));
            agent.input(alert("1.a", "gate", "person"));
            assert!(agent.engine.open().is_none(), "{state}");
        }
        for state in ["armed_away", "pending", "unavailable"] {
            agent.heard_home(alarm(state));
            assert!(agent.armed(), "{state}");
        }
        agent.input(alert("1.b", "street", "person"));
        agent.input(alert("1.c", "gate", "dog"));
        assert!(agent.engine.open().is_none());
        agent.input(alert("1.a", "gate", "person"));
        assert!(next_check(&mut agent, now()).alarm);
        agent.input(alert("1.d", "yard", "car"));
        assert_eq!(agent.engine.open().unwrap().cameras, ["gate", "yard"]);

        agent.change_controls(|controls| controls.analysis = false);
        assert_eq!(agent.due(now() + 60).len(), 1, "still watched");
        agent.heard_home(alarm("disarmed"));
        assert!(
            agent.engine.stale_review(now() + 60, 60).is_none(),
            "let go"
        );
        agent.heard_home(alarm("armed_away"));
        agent.heard_home(Heard::Down("gone".into()));
        assert!(agent.armed() && agent.faults.contains_key("home"));
        let (agent, _events) = still_agent(&dir);
        assert!(agent.armed(), "the last known state counts after a restart");
        let (agent, _events) = guarding(&TestDir::new());
        assert!(!agent.armed(), "with none, it is not armed");
    }

    #[test]
    fn a_late_answer_about_someone_who_left_ten_minutes_ago_detects_nobody() {
        for (answer, detects) in [(595, true), (605, false)] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            agent.heard_home(alarm("armed_away"));
            agent.input(alert("1.a", "gate", "person"));
            let at = now();
            let check = next_check(&mut agent, at);
            let stills = vec![Still {
                token: "1".into(),
                camera: "gate".into(),
                shows: at,
                saved: at,
                close: false,
            }];
            let failed = Checked {
                result: Err(Failure::Ai("It took too long.".into())),
                package: Some(Arc::new(Package {
                    requests: 0,
                    stills: stills.clone(),
                    evidence: String::new(),
                })),
            };
            agent.checked(&check, failed, at + 5);
            let again = next_check(&mut agent, at + 590);
            assert!(again.package.is_some());
            let late = at + answer;
            let mut found = answered(super::super::Seen::Yes);
            found.result.as_mut().ok().unwrap().stills = stills;
            agent.checked(&again, found, late);
            assert_eq!(detected(&agent, late), detects, "after {answer} seconds");
            assert!(!agent.due(late + 5).is_empty() || detects, "looks again");
        }
    }

    #[test]
    fn a_detection_that_became_an_alert_is_looked_at_from_that_moment() {
        let mut engine = Engine::default();
        let began = 1_000;
        let mut hear = |severity, at| {
            let heard = ReviewEvent {
                severity,
                ..going_on(&format!("{began}.5-a"), "gate")
            };
            engine.review(heard, at, || "a".into());
            seen_on(engine.open().unwrap(), "gate", 0).started
        };
        assert_eq!(hear(Severity::Detection, began + 2), began);
        assert_eq!(hear(Severity::Alert, began + 15), began + 15);
        assert_eq!(hear(Severity::Alert, began + 20), began + 15);
    }

    async fn taken(
        agent: &mut Agent,
        events: &mut UnboundedReceiver<Event>,
        at: u64,
    ) -> (Check, Vec<Still>) {
        let check = next_check(agent, at);
        agent.ask(check.clone(), None, now());
        loop {
            if let Event::Checked(_, checked) = within("the check", events.recv()).await {
                let stills = checked.package.as_ref().unwrap().stills.clone();
                agent.checked(&check, *checked, now());
                return (check, stills);
            }
        }
    }

    #[tokio::test]
    async fn a_request_during_a_look_is_read_out_after_its_own_look() {
        let dir = TestDir::new();
        let (mut agent, mut events) = guarding(&dir);
        let (base, _) = server(|_| JPEG.into()).await;
        let answer = crate::security::testing::answer("no", "none").to_string();
        let answer = json!({ "choices": [{ "message": { "content": answer } }] }).to_string();
        let (ai, _) = server(move |_| answer.clone().into_bytes()).await;
        agent.config.frigate_url = Some(base);
        agent.config.ai.url = ai;
        agent.layout = Some(Layout {
            cameras: vec!["gate".into()],
            ..Layout::default()
        });
        let trips = |agent: &mut Agent, reason| {
            agent.request(&Request {
                cameras: vec!["gate".into()],
                minutes: 1,
                ..request(reason)
            });
        };
        trips(&mut agent, "Gate beam");
        agent.save();
        let first = next_check(&mut agent, now() + 3);
        agent.ask(first.clone(), None, now());
        trips(&mut agent, "Kitchen window broken");
        let mut said = Vec::new();
        loop {
            if let Event::Checked(_, checked) = within("the look", events.recv()).await {
                agent.checked(&first, *checked, now());
                break;
            }
        }
        said.append(&mut agent.engine.announcements);
        taken(&mut agent, &mut events, now() + 3).await;
        said.append(&mut agent.engine.announcements);
        let said: Vec<&str> = said.iter().map(|one| one.message.as_str()).collect();
        assert_eq!(said.len(), 2, "{said:?}");
        assert!(said[0].starts_with("Gate beam. No threat."), "{said:?}");
        assert!(said[1].starts_with("Kitchen window broken. No threat."));
    }

    #[tokio::test]
    async fn two_requests_with_late_pictures_are_each_looked_at_told_and_read_out_once() {
        let dir = TestDir::new();
        let (mut agent, mut events) = guarding(&dir);
        let (base, _) = server(|_| JPEG.into()).await;
        let answers = [("yes", "high"), ("no", "none")].map(|(person, threat)| {
            let answer = crate::security::testing::answer(person, threat).to_string();
            json!({ "choices": [{ "message": { "content": answer } }] }).to_string()
        });
        let asked = std::cell::Cell::new(0);
        let (ai, _) = server(move |_| {
            asked.set(asked.get() + 1);
            answers[usize::from(asked.get() > 1)].clone().into_bytes()
        })
        .await;
        agent.config.frigate_url = Some(base);
        agent.config.ai.url = ai;
        agent.remember(Memory {
            analysis_since: Some(now() - 7200),
            ..agent.memory.clone()
        });
        let cameras = ["gate", "yard"].map(String::from).to_vec();
        agent.layout = Some(Layout {
            cameras: cameras.clone(),
            ..Layout::default()
        });
        let trips = |agent: &mut Agent, reason| {
            agent.request(&Request {
                cameras: cameras.clone(),
                near: vec!["gate".into()],
                minutes: 5,
                ..request(reason)
            });
            agent.save();
        };
        trips(&mut agent, "Gate beam");
        let first = next_check(&mut agent, now() + 3);
        agent.ask(first.clone(), None, now());
        trips(&mut agent, "Window");
        loop {
            if let Event::Checked(_, checked) = within("the look", events.recv()).await {
                agent.checked(&first, *checked, now());
                break;
            }
        }
        assert!(detected(&agent, now()));
        let level = |agent: &Agent| agent.engine.assessment().unwrap().threat;
        assert_eq!(level(&agent), Some(crate::security::Threat::High));
        let mut looks = vec![first.about(0).cameras];
        let later = now() + 3;
        while !agent.due(later).is_empty() {
            let (check, _) = taken(&mut agent, &mut events, later).await;
            looks.push(check.about(0).cameras);
        }
        looks.sort();
        assert_eq!(looks, [["gate"], ["gate"], ["yard"]]);
        assert_eq!(
            level(&agent),
            Some(crate::security::Threat::None),
            "the gate is empty now"
        );

        while agent.engine.next_shot(now()).is_some() {
            agent.start_fetch();
            let event = within("a picture", events.recv()).await;
            agent.handle(event);
        }
        let mut late = Vec::new();
        while !agent.due(later).is_empty() {
            let (check, stills) = taken(&mut agent, &mut events, later).await;
            assert!(stills.iter().any(|still| still.shows + 200 < now()));
            late.push(check.about(0).cameras);
        }
        late.sort();
        assert_eq!(late, [["gate"], ["yard"]], "once more each");
        let said = agent.engine.announcements.iter();
        let said: Vec<_> = said.map(|one| one.message.as_str()).collect();
        assert_eq!(said.len(), 2, "{said:?}");
        assert!(said[0].starts_with("Gate beam. High threat."), "{said:?}");
        assert!(said[1].starts_with("Window. No threat."), "{said:?}");
        let mut ended = agent.engine.open().unwrap().clone();
        ended.ended = Some(now());
        assert_eq!(ended.known_threat(), Some(crate::security::Threat::High));
    }

    async fn asked_about_five_minutes(
        dir: &TestDir,
        answers: [&'static str; 4],
    ) -> (Agent, UnboundedReceiver<Event>) {
        let (mut agent, events) = guarding(dir);
        let (base, _) = server(|_| JPEG.into()).await;
        let asked = std::cell::Cell::new(0);
        let (ai, _) = server(move |_| {
            let person = answers[asked.replace(asked.get() + 1)];
            if person == "error" {
                return b"broken".into();
            }
            let answer = crate::security::testing::answer(person, "low").to_string();
            let answer = json!({ "choices": [{ "message": { "content": answer } }] });
            answer.to_string().into_bytes()
        })
        .await;
        agent.config.frigate_url = Some(base);
        agent.config.ai.url = ai;
        agent.remember(Memory {
            analysis_since: Some(now() - 7200),
            ..agent.memory.clone()
        });
        agent.layout = Some(Layout {
            cameras: vec!["gate".into()],
            ..Layout::default()
        });
        agent.request(&Request {
            cameras: vec!["gate".into()],
            minutes: 5,
            ..request("Gate beam")
        });
        agent.save();
        (agent, events)
    }

    async fn fetch_all(agent: &mut Agent, events: &mut UnboundedReceiver<Event>) {
        while agent.engine.next_shot(now()).is_some() {
            agent.start_fetch();
            let event = within("a picture", events.recv()).await;
            agent.handle(event);
        }
    }

    fn oldest(stills: &[Still]) -> u64 {
        stills.iter().map(|still| still.shows).min().unwrap()
    }

    #[tokio::test]
    async fn late_pictures_from_before_the_alarm_was_on_detect_nobody_on_a_retry() {
        let dir = TestDir::new();
        let answers = ["no", "error", "yes", "no"];
        let (mut agent, mut events) = asked_about_five_minutes(&dir, answers).await;
        taken(&mut agent, &mut events, now() + 3).await;
        fetch_all(&mut agent, &mut events).await;
        let (_, late) = taken(&mut agent, &mut events, now()).await;
        assert!(oldest(&late) + 290 < now(), "the late pictures");
        assert!(!detected(&agent, now()));

        agent.heard_home(alarm("armed_away"));
        let armed = agent.memory.armed_since.unwrap();
        let (_, again) = taken(&mut agent, &mut events, now() + 61).await;
        assert!(oldest(&again) >= armed, "only from after that");
        assert!(detected(&agent, now()), "someone who is there now");
    }

    #[tokio::test]
    async fn a_picture_from_the_second_the_alarm_turned_on_is_left_out() {
        let dir = TestDir::new();
        let (mut agent, mut events) = asked_about_five_minutes(&dir, ["yes"; 4]).await;
        agent.heard_home(alarm("armed_away"));
        let armed = agent.memory.armed_since.unwrap();
        let incident = agent.engine.open().unwrap().id.clone();
        let store = Store::open(agent.files.incidents()).unwrap();
        let mut save = |shows| {
            let token = store.save_still(&incident, JPEG).unwrap();
            let still = Still {
                token: token.clone(),
                camera: "gate".into(),
                shows,
                saved: shows,
                close: false,
            };
            agent.engine.add_stills(&incident, &[still]);
            token
        };
        let (leaving, after) = (save(armed), save(armed + 1));
        let (_, stills) = taken(&mut agent, &mut events, now() + 3).await;
        let has = |token: &str| stills.iter().any(|still| still.token == token);
        assert!(!has(&leaving) && has(&after));
        assert!(detected(&agent, now()));
    }

    #[tokio::test]
    async fn late_pictures_are_not_asked_about_again_once_they_are_old() {
        let dir = TestDir::new();
        let (mut agent, mut events) = asked_about_five_minutes(&dir, ["no"; 4]).await;
        taken(&mut agent, &mut events, now() + 3).await;
        fetch_all(&mut agent, &mut events).await;
        let at = now();
        let late = next_check(&mut agent, at);
        assert_eq!(late.more.len(), 3);
        let full = Checked {
            result: Err(Failure::Limit("30 this hour.".into())),
            package: None,
        };
        agent.checked(&late, full, at);
        let again = next_check(&mut agent, at + 560);
        assert!(again.more.iter().all(|still| at + 560 < still.shows + 600));
        assert!(again.more.is_empty() && !again.past, "a plain look");
    }

    #[tokio::test]
    async fn a_slow_answer_about_an_old_picture_is_checked_with_new_ones_at_once() {
        let dir = TestDir::new();
        let (mut agent, mut events) =
            asked_about_five_minutes(&dir, ["yes", "no", "no", "no"]).await;
        fetch_all(&mut agent, &mut events).await;
        let at = now();
        let check = next_check(&mut agent, at);
        let mut slow = answered(super::super::Seen::Yes);
        let stills = agent.engine.open().unwrap().stills.clone();
        slow.result.as_mut().ok().unwrap().stills = stills.clone();
        let late = oldest(&stills) + 600;
        agent.checked(&check, slow, late);
        assert!(!detected(&agent, late), "they may have left");
        let (_, new) = taken(&mut agent, &mut events, late).await;
        assert!(oldest(&new) >= at, "no earlier picture");
        assert!(detected(&agent, now()), "still there");
    }

    #[tokio::test]
    async fn an_alert_during_a_slow_answer_is_still_looked_at() {
        let dir = TestDir::new();
        let (mut agent, mut events) = guarding(&dir);
        let (base, _) = server(|_| JPEG.into()).await;
        let reply = crate::security::testing::answer("yes", "low").to_string();
        let reply = json!({ "choices": [{ "message": { "content": reply } }] }).to_string();
        let (ai, _) = server(move |_| reply.clone().into_bytes()).await;
        agent.config.frigate_url = Some(base);
        agent.config.ai.url = ai;
        agent.heard_home(alarm("armed_away"));
        let began = now() - 610;
        agent.remember(Memory {
            armed_since: Some(began - 60),
            ..agent.memory.clone()
        });
        let id = || format!("{began}-ab");
        let pass = |agent: &mut Agent, at: u64| {
            for (stage, heard) in [(Stage::New, at + 1), (Stage::End, at + 30)] {
                let event = ReviewEvent {
                    stage,
                    ..going_on(&format!("{at}.5-a"), "gate")
                };
                agent.engine.review(event, heard, id);
            }
        };
        pass(&mut agent, began);
        agent.save();
        let check = next_check(&mut agent, began + 5);
        pass(&mut agent, began + 400);
        let mut slow = answered(super::super::Seen::Yes);
        slow.result.as_mut().ok().unwrap().stills = vec![Still {
            token: "t".into(),
            camera: "gate".into(),
            shows: began + 5,
            saved: began + 5,
            close: false,
        }];
        agent.checked(&check, slow, now());
        assert!(!detected(&agent, now()), "too long ago");

        let (_, stills) = taken(&mut agent, &mut events, now()).await;
        let second = began + 400..began + 430;
        assert!(stills.iter().any(|still| second.contains(&still.shows)));
        assert!(oldest(&stills) >= second.start, "not the first alert");
        assert!(detected(&agent, now()));
    }

    #[test]
    fn an_answer_counts_by_its_oldest_picture_also_for_a_camera() {
        for (age, detects) in [(599, true), (600, false)] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            agent.heard_home(alarm("armed_away"));
            agent.input(alert("1.a", "gate", "person"));
            let at = now();
            let check = next_check(&mut agent, at);
            let mut slow = answered(super::super::Seen::Yes);
            slow.result.as_mut().ok().unwrap().stills = [at, at + 60]
                .map(|shows| Still {
                    token: shows.to_string(),
                    camera: "gate".into(),
                    shows,
                    saved: shows,
                    close: false,
                })
                .into();
            agent.checked(&check, slow, at + age);
            assert_eq!(detected(&agent, at + age), detects, "after {age} seconds");
            assert_eq!(agent.due(at + age).len(), usize::from(!detects), "at once");
        }
    }

    #[tokio::test]
    async fn someone_from_long_before_a_request_is_told_but_detects_nobody() {
        let dir = TestDir::new();
        let (mut agent, mut events) = guarding(&dir);
        let (base, _) = server(|_| JPEG.into()).await;
        let answers = ["no", "yes"].map(|person| {
            let answer = crate::security::testing::answer(person, "low").to_string();
            json!({ "choices": [{ "message": { "content": answer } }] }).to_string()
        });
        let asked = std::cell::Cell::new(0);
        let (ai, _) = server(move |_| {
            asked.set(asked.get() + 1);
            answers[usize::from(asked.get() > 1)].clone().into_bytes()
        })
        .await;
        agent.config.frigate_url = Some(base);
        agent.config.ai.url = ai;
        agent.remember(Memory {
            analysis_since: Some(now() - 7200),
            ..agent.memory.clone()
        });
        agent.layout = Some(Layout {
            cameras: vec!["gate".into()],
            ..Layout::default()
        });
        let begun = now();
        agent.request(&Request {
            cameras: vec!["gate".into()],
            minutes: 30,
            ..request("Gate beam")
        });
        agent.save();
        while agent.engine.open().unwrap().stills.len() < 4 {
            agent.start_fetch();
            let event = within("a picture", events.recv()).await;
            agent.handle(event);
        }
        let oldest = |stills: &[Still]| stills.iter().map(|still| still.shows).min().unwrap();
        let (_, first) = taken(&mut agent, &mut events, now()).await;
        assert!(oldest(&first) + 540 > begun, "only what is recent");
        let (_, second) = taken(&mut agent, &mut events, now()).await;
        assert!(oldest(&second) + 1795 < begun, "once more, with the rest");
        let incident = agent.engine.open().unwrap();
        assert!(incident.confirmed, "it is told");
        assert!(!detected(&agent, now()), "they left long ago");
        assert!(agent.due(now() + 100).is_empty());
    }

    #[tokio::test]
    async fn a_new_look_at_a_long_alert_has_no_picture_from_its_start() {
        for (ago, earlier) in [(400, true), (1500, false)] {
            let dir = TestDir::new();
            let (mut agent, mut events) = guarding(&dir);
            let (base, _) = server(|_| JPEG.into()).await;
            agent.config.frigate_url = Some(base);
            let began = now() - ago;
            agent.remember(Memory {
                analysis_since: Some(began - 60),
                ..agent.memory.clone()
            });
            let id = || format!("{began}-ab");
            let event = going_on(&format!("{began}.5-a"), "gate");
            agent.engine.review(event, began + 1, id);
            agent.save();
            let (_, stills) = taken(&mut agent, &mut events, now()).await;
            let old = stills.iter().any(|still| still.shows < began + 5);
            assert_eq!(old, earlier, "{ago} seconds");
        }
    }

    #[tokio::test]
    async fn a_question_that_starts_late_shows_the_moment_of_its_alert_once() {
        for recorded in [true, false] {
            let dir = TestDir::new();
            let (mut agent, mut events) = guarding(&dir);
            let (base, _) = server(move |line| {
                if line.contains("/recordings/") && !recorded {
                    return b"not recorded yet".to_vec();
                }
                JPEG.into()
            })
            .await;
            let reply = crate::security::testing::answer("no", "none").to_string();
            let reply = json!({ "choices": [{ "message": { "content": reply } }] }).to_string();
            let (ai, _) = server(move |_| reply.clone().into_bytes()).await;
            agent.config.frigate_url = Some(base);
            agent.config.ai.url = ai;
            let began = now() - 15;
            agent.remember(Memory {
                analysis_since: Some(began - 60),
                ..agent.memory.clone()
            });
            let event = |stage| ReviewEvent {
                stage,
                ..going_on(&format!("{began}.5-a"), "gate")
            };
            let id = || format!("{began}-ab");
            agent.engine.review(event(Stage::New), began + 1, id);
            agent.engine.review(event(Stage::End), began + 5, id);
            agent.save();
            let token = agent.store.save_still(&id(), JPEG).unwrap();
            let (_, shot) = agent.engine.next_shot(now()).unwrap();
            let still = Still {
                token,
                camera: "gate".into(),
                shows: began + 2,
                saved: began + 2,
                close: false,
            };
            if !recorded {
                agent.engine.shot_saved(&id(), &shot, still);
            }
            let (_, stills) = taken(&mut agent, &mut events, now()).await;
            let then = |stills: &[Still]| {
                let shown = stills.iter().filter(|still| !still.close);
                shown
                    .filter(|s| (began..began + 5).contains(&s.shows))
                    .count()
            };
            assert_eq!(then(&stills), 1, "recorded: {recorded}");
            assert!(stills.is_sorted_by_key(|still| still.shows), "oldest first");
            assert!(stills.last().unwrap().shows >= began + 15);

            let next = ReviewEvent {
                stage: Stage::New,
                ..going_on(&format!("{}.5-b", now()), "gate")
            };
            agent.engine.review(next, now() + 1, id);
            let (_, stills) = taken(&mut agent, &mut events, now() + 70).await;
            assert_eq!(then(&stills), 0, "they may have left since");
        }
    }

    fn going_on(id: &str, camera: &str) -> ReviewEvent {
        ReviewEvent {
            id: id.into(),
            camera: camera.into(),
            severity: Severity::Alert,
            stage: Stage::Update,
            objects: vec!["person".into()],
            detections: Vec::new(),
        }
    }

    fn ask(agent: &mut Agent) -> Option<u64> {
        agent.config.frigate_url = Some("http://127.0.0.1:1".into());
        agent.ask_what_goes_on(now());
        agent
            .catch_up
            .asking
            .as_ref()
            .map(|(sequence, _)| *sequence)
    }

    fn answer_with(agent: &mut Agent, sequence: u64, found: &[ReviewEvent]) {
        agent.handle(Event::GoingOn(
            sequence,
            Ok(GoingOn {
                alerts: found.to_vec(),
                left: BTreeSet::new(),
                unsure: None,
            }),
        ));
    }

    fn arm(agent: &mut Agent, state: &str) {
        agent.heard_home(alarm(state));
    }

    #[tokio::test]
    async fn who_is_still_there_when_the_guard_begins_gets_a_look_of_their_own() {
        for by_alarm in [true, false] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            let turn = |agent: &mut Agent, on: bool| {
                if by_alarm {
                    arm(agent, if on { "armed_away" } else { "disarmed" });
                } else {
                    agent.change_controls(|controls| controls.analysis = on);
                }
            };
            agent.change_controls(|controls| controls.analysis = false);
            arm(&mut agent, "arming");
            agent.input(alert("1.a", "gate", "person"));
            assert_eq!(ask(&mut agent), None, "nothing is on");
            assert!(agent.engine.open().is_none());

            let begun = now();
            turn(&mut agent, true);
            let sequence = ask(&mut agent).unwrap();
            assert_eq!(ask(&mut agent), Some(sequence), "asked once");
            answer_with(
                &mut agent,
                sequence,
                &[going_on("1.a", "gate"), going_on("1.b", "gate")],
            );
            let incident = agent.engine.open().unwrap().clone();
            assert_eq!(incident.reviews.len(), 2);
            assert!(incident.reviews.values().all(|r| r.started >= begun));
            assert!(agent.on_guard_since().unwrap() >= begun);
            let check = next_check(&mut agent, now());
            assert!(check.first && check.package.is_none());

            turn(&mut agent, false);
            agent.checked(&check, answered(super::super::Seen::Yes), now());
            turn(&mut agent, true);
            assert!(!detected(&agent, now()), "it takes a new look");
            let sequence = ask(&mut agent).unwrap();
            answer_with(&mut agent, sequence, &[going_on("1.a", "gate")]);
            assert_eq!(agent.engine.open().unwrap().id, incident.id);
            assert!(!agent.due(now() + 60).is_empty(), "the same incident");

            turn(&mut agent, false);
            while let Some((id, shot)) = agent.engine.next_shot(now()) {
                agent.engine.shot_failed(&id, &shot, false, now());
            }
            agent.engine.hold_open(false);
            agent.engine.tick(now() + 600, &[]);
            agent.save();
            assert!(agent.engine.open().is_none());
            turn(&mut agent, true);
            agent.input(alert("1.a", "gate", "person"));
            let again = agent.engine.open().unwrap();
            assert_eq!(again.reviews.len(), 1, "a new incident");
        }
    }

    #[tokio::test]
    async fn an_alert_that_ends_while_frigate_is_asked_starts_nothing() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        arm(&mut agent, "armed_away");
        let sequence = ask(&mut agent).unwrap();
        let mut ended = going_on("1.a", "gate");
        ended.stage = Stage::End;
        agent.input(Input::Review(ended.clone()));
        answer_with(&mut agent, sequence, &[going_on("1.a", "gate")]);
        assert!(agent.engine.open().is_none());

        agent.input(Input::FrigateStarted);
        let sequence = ask(&mut agent).unwrap();
        agent.input(alert("1.b", "gate", "person"));
        let heard = agent.engine.open().unwrap().reviews["1.b"].heard;
        answer_with(&mut agent, sequence, &[going_on("1.b", "gate")]);
        let incident = agent.engine.open().unwrap();
        assert_eq!(incident.reviews.len(), 1);
        assert_eq!(incident.reviews["1.b"].heard, heard, "nothing new");
        ended.id = "1.b".into();
        agent.input(Input::Review(ended));
        answer_with(&mut agent, sequence, &[going_on("1.b", "gate")]);
        assert!(agent.engine.open().unwrap().reviews["1.b"].ended);
    }

    #[tokio::test]
    async fn an_answer_from_before_the_alarm_was_turned_off_and_on_does_not_count() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.change_controls(|controls| controls.analysis = false);
        arm(&mut agent, "armed_away");
        let old = ask(&mut agent).unwrap();
        arm(&mut agent, "disarmed");
        answer_with(&mut agent, old, &[going_on("1.a", "gate")]);
        assert!(agent.engine.open().is_none(), "the alarm is off");
        arm(&mut agent, "armed_away");
        answer_with(&mut agent, old, &[going_on("1.a", "gate")]);
        assert!(
            agent.engine.open().is_none(),
            "another answer is on its way"
        );
        let new = ask(&mut agent).unwrap();
        answer_with(
            &mut agent,
            new,
            &[going_on("1.s", "street"), going_on("1.a", "gate")],
        );
        assert_eq!(agent.engine.open().unwrap().cameras, ["gate"]);
        assert_eq!(ask(&mut agent), None, "it is answered");
    }

    #[tokio::test]
    async fn frigate_is_asked_again_until_it_answers() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        arm(&mut agent, "armed_away");
        for failed in 1..=8 {
            agent.catch_up.due = Some(Instant::now());
            let sequence = ask(&mut agent).unwrap();
            agent.handle(Event::GoingOn(sequence, Err("No answer.".into())));
            let wait = agent.catch_up.due.unwrap() - Instant::now();
            assert!(wait > Duration::from_secs(1) && wait <= CATCH_UP_RETRY_MOST);
            assert_eq!(agent.faults.contains_key("alerts"), failed >= 3);
            assert_eq!(ask(&mut agent), None, "not at once");
        }
        agent.catch_up.due = Some(Instant::now());
        let sequence = ask(&mut agent).unwrap();
        answer_with(&mut agent, sequence, &[going_on("1.a", "gate")]);
        assert!(agent.engine.open().is_some());
        assert!(!agent.faults.contains_key("alerts"));
    }

    #[tokio::test]
    async fn frigate_is_asked_when_the_agent_the_broker_or_frigate_is_back() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        arm(&mut agent, "armed_away");
        let (mut agent, _events) = {
            drop(agent);
            still_agent(&dir)
        };
        let mut asked = ask(&mut agent).expect("the agent started");
        answer_with(&mut agent, asked, &[]);
        assert_eq!(ask(&mut agent), None);
        agent.config.connection = Some(Connection {
            host: "127.0.0.1".into(),
            port: 1,
            ..Connection::default()
        });
        agent.start_link();
        let generation = agent.link.as_ref().unwrap().generation;
        let options = rumqttc::MqttOptions::new("x", "127.0.0.1", 1);
        let (client, _polled) = AsyncClient::new(options, 1);
        agent.handle(Event::Up(generation, client));
        asked = ask(&mut agent).expect("the broker is back");
        answer_with(&mut agent, asked, &[]);
        agent.input(Input::FrigateStarted);
        assert!(ask(&mut agent).is_some(), "Frigate is back");
    }

    #[test]
    fn an_alert_going_on_when_the_alarm_turns_on_is_checked_without_an_update() {
        async_runtime::block_on(async {
            let mut stand = stand(None).await;
            let reply = json!({ "choices": [{ "message": { "content":
                crate::security::testing::answer("yes", "medium").to_string() } }] })
            .to_string();
            let (ai, _asked) = server(move |_| reply.clone().into_bytes()).await;
            let answers = std::cell::Cell::new(0);
            let started = now() - 900;
            let (frigate, mut lines) = server(move |line| {
                if line.contains("/api/config") {
                    CONFIG.into()
                } else if line.contains("/api/review?") {
                    answers.set(answers.get() + 1);
                    if answers.get() == 1 {
                        return b"starting".to_vec();
                    }
                    json!([{
                        "id": format!("{started}.5-abc"), "camera": "front_door",
                        "start_time": started, "end_time": null, "severity": "alert",
                        "data": { "objects": ["person"], "detections": [] },
                    }])
                    .to_string()
                    .into_bytes()
                } else {
                    JPEG.into()
                }
            })
            .await;
            let first = json!({ "a": { "alarm_control_panel.home": { "s": "arming", "a": {} } } });
            let ha = crate::security::testing::home_assistant(first).await;
            let mut config = stand.files.config().unwrap();
            config.frigate_url = Some(frigate);
            config.home = home_config().home;
            config.home.url = ha.url.clone();
            config.home.cameras = vec!["front_door".into()];
            config.ai = home_config().ai;
            config.ai.url = ai;
            stand.files.save_config(&config).unwrap();
            stand
                .files
                .change_controls(|controls| controls.analysis = false)
                .unwrap();
            let agent = tokio::spawn(serve(stand.files.clone()));
            within("the alarm's state", async {
                while stand.files.memory().alarm.is_none() {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                Some(())
            })
            .await;
            ha.send
                .send(
                    json!({ "c": { "alarm_control_panel.home": { "+": { "s": "armed_away" } } } }),
                )
                .unwrap();
            stand.hear("detected/state", "ON").await;
            within("the message", stand.messages.recv()).await;
            let asked = |lines: &mut UnboundedReceiver<String>| {
                let mut count = 0;
                while let Ok(line) = lines.try_recv() {
                    count += usize::from(line.contains("/api/review?"));
                    let early = format!("/recordings/{}/", started - 5);
                    assert!(!line.contains(&early), "{line}");
                }
                count
            };
            assert_eq!(asked(&mut lines), 2, "tried again once");
            stand
                .publish
                .send(("frigate/available".into(), "online".into()))
                .unwrap();
            within("another question", async {
                while asked(&mut lines) == 0 {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                Some(())
            })
            .await;
            agent.abort();
        });
    }

    fn open_alert(id: &str, began: u64, detections: &[&str]) -> serde_json::Value {
        json!({
            "id": id, "camera": "gate", "start_time": began, "end_time": null,
            "severity": "alert",
            "data": { "objects": ["person"], "detections": detections },
        })
    }

    fn tracked(id: &str, label: &str, began: u64, moved: u64) -> serde_json::Value {
        json!({
            "id": id, "camera": "gate", "label": label, "start_time": began, "end_time": null,
            "data": { "max_severity": "alert", "path_data": [[[0.5, 0.5], moved]] },
        })
    }

    type Going = Arc<std::sync::Mutex<(Vec<serde_json::Value>, Vec<serde_json::Value>)>>;

    async fn frigate_with(going: &Going) -> (String, UnboundedReceiver<String>) {
        let going = going.clone();
        server(move |line| {
            let (alerts, tracked) = going.lock().unwrap().clone();
            let extra = line.contains("/api/event");
            if extra && tracked.contains(&json!("broken")) {
                return b"starting".to_vec();
            }
            let found = if line.contains("/api/review?") {
                alerts
            } else if line.contains("/api/event_ids?") {
                if line.contains("unknown") {
                    return b"starting".to_vec();
                }
                let asked = line.split("ids=").nth(1).unwrap();
                let known = asked.split_whitespace().next().unwrap().split("%2C");
                let known = known.filter(|id| !id.contains("unsaved"));
                known.map(|id| json!({ "id": id })).collect()
            } else if line.contains("/api/events?") {
                let after = line.split("after=").nth(1);
                let after = after.and_then(|rest| rest.split(['&', ' ']).next()?.parse().ok());
                let after: f64 = after.unwrap_or_default();
                let open = line.contains("in_progress=1");
                let mut found = tracked;
                found.retain(|one| {
                    one["start_time"].as_f64().unwrap() > after
                        && (!open || one["end_time"].is_null())
                });
                found
            } else {
                Vec::new()
            };
            serde_json::Value::from(found).to_string().into_bytes()
        })
        .await
    }

    async fn look_again(agent: &mut Agent, events: &mut UnboundedReceiver<Event>) -> bool {
        if agent.catch_up.due.is_none() {
            return false;
        }
        agent.catch_up.due = Some(Instant::now());
        agent.ask_what_goes_on(now());
        loop {
            let event = within("Frigate's answer", events.recv()).await;
            let answer = matches!(event, Event::GoingOn(..));
            agent.handle(event);
            if answer {
                return true;
            }
        }
    }

    async fn leaving(
        going: &Going,
        by_alarm: bool,
        dir: &TestDir,
    ) -> (Agent, UnboundedReceiver<Event>) {
        let (base, _) = frigate_with(going).await;
        let (mut agent, events) = guarding(dir);
        agent.config.ai = crate::security::ai::Ai::default();
        agent.config.frigate_url = Some(base);
        agent.change_controls(|controls| controls.analysis = false);
        if by_alarm {
            arm(&mut agent, "armed_away");
        }
        agent.change_controls(|controls| controls.analysis = true);
        (agent, events)
    }

    #[tokio::test]
    async fn without_an_ai_an_alert_nobody_is_in_any_more_waits_for_someone() {
        for by_alarm in [true, false] {
            let dir = TestDir::new();
            let began = now() - 60;
            let id = format!("{began}.5-a");
            let parked = tracked("car", "car", began - 90_000, began + 10);
            let alerts = vec![open_alert(&id, began, &["owner", "car"])];
            let going = Going::default();
            *going.lock().unwrap() = (alerts.clone(), vec![parked.clone()]);
            let (mut agent, mut events) = leaving(&going, by_alarm, &dir).await;
            agent.remember(Memory {
                analysis_since: Some(began + 20),
                armed_since: agent.memory.armed_since.map(|_| began + 20),
                ..agent.memory.clone()
            });
            for _ in 0..3 {
                assert!(
                    look_again(&mut agent, &mut events).await,
                    "it keeps looking"
                );
                assert!(agent.engine.open().is_none(), "the owner has gone");
            }
            let wait = agent.catch_up.due.unwrap() - Instant::now();
            assert!(wait > Duration::from_secs(3) && wait <= Duration::from_secs(5));

            let thief = tracked("thief", "person", now(), now());
            going.lock().unwrap().1 = vec![parked.clone(), thief];
            assert!(look_again(&mut agent, &mut events).await);
            let incident = agent.engine.open().expect("someone came");
            assert_eq!(incident.cameras, ["gate"]);
            assert!(incident.reviews[&id].started + 6 >= now(), "only just");
            assert!(!look_again(&mut agent, &mut events).await, "it is taken");
        }
    }

    #[tokio::test]
    async fn without_an_ai_it_stops_looking_when_the_alert_ends_or_the_guard_does() {
        let dir = TestDir::new();
        let began = now() - 60;
        let id = format!("{began}.5-a");
        let going = Going::default();
        going.lock().unwrap().0 = vec![open_alert(&id, began, &["owner"])];
        let (mut agent, mut events) = leaving(&going, false, &dir).await;
        assert!(look_again(&mut agent, &mut events).await);
        agent.change_controls(|controls| controls.analysis = false);
        agent.ask_what_goes_on(now());
        assert!(agent.catch_up.due.is_none() && agent.catch_up.asking.is_none());

        agent.change_controls(|controls| controls.analysis = true);
        assert!(look_again(&mut agent, &mut events).await);
        going.lock().unwrap().0.clear();
        assert!(look_again(&mut agent, &mut events).await);
        assert!(!look_again(&mut agent, &mut events).await, "it ended");
        assert!(agent.engine.open().is_none());

        going.lock().unwrap().0 = vec![open_alert(&id, began, &["owner"])];
        agent.catch_up = CatchUp::now();
        assert!(look_again(&mut agent, &mut events).await);
        agent.input(alert(&id, "gate", "person"));
        assert!(agent.engine.open().is_some(), "Frigate says there is more");
    }

    #[tokio::test]
    async fn without_an_ai_an_open_alert_counts_when_someone_is_or_may_be_there() {
        let now = now();
        let (began, before) = (now - 60, now - 30);
        let id = format!("{began}.5-a");
        let person = tracked("there", "person", began, before);
        let drives = tracked("car", "car", began - 90_000, now + 1);
        let parks = tracked("car", "car", began, before);
        let mut low = tracked("new", "person", now, now);
        low["data"]["max_severity"] = "detection".into();
        let statue = tracked("statue", "person", began - 90_000, began - 80_000);
        for (what, detections, tracked, counts) in [
            (
                "someone who stays",
                vec!["there"],
                vec![person.clone()],
                true,
            ),
            ("someone who joined", vec!["owner"], vec![person], true),
            ("a car that drives", vec!["owner"], vec![drives], true),
            ("a car that was parked", vec!["car"], vec![parks], false),
            (
                "someone past the alert zone",
                vec!["owner"],
                vec![low],
                false,
            ),
            ("a statue", vec!["owner"], vec![statue], false),
            ("not saved by Frigate", vec!["unsaved"], vec![], true),
            ("no objects at all", vec![], vec![], true),
        ] {
            let dir = TestDir::new();
            let going = Going::default();
            *going.lock().unwrap() = (vec![open_alert(&id, began, &detections)], tracked);
            let (mut agent, mut events) = leaving(&going, false, &dir).await;
            assert!(look_again(&mut agent, &mut events).await);
            assert_eq!(agent.engine.open().is_some(), counts, "{what}");
        }
        let dir = TestDir::new();
        let going = Going::default();
        going.lock().unwrap().0 = vec![open_alert(&id, began, &["gone"])];
        let (mut agent, mut events) = leaving(&going, false, &dir).await;
        agent.remember(Memory {
            analysis_since: Some(began - 10),
            ..agent.memory.clone()
        });
        assert!(look_again(&mut agent, &mut events).await);
        assert!(agent.engine.open().is_some(), "it began on guard");
    }

    #[tokio::test]
    async fn without_an_ai_someone_who_came_and_went_between_two_looks_counts() {
        let on = now() - 30;
        let id = format!("{}.5-a", on - 30);
        let gone = |id: &str, began: u64, severity: &str| {
            let mut gone = tracked(id, "person", began, on + 12);
            gone["end_time"] = (on + 13).into();
            gone["data"]["max_severity"] = severity.into();
            gone
        };
        let mut elsewhere = gone("other", on + 10, "alert");
        elsewhere["camera"] = "yard".into();
        for (what, track, counts) in [
            ("a visitor", gone("visitor", on + 10, "alert"), true),
            ("the owner", gone("owner", on - 30, "alert"), false),
            (
                "not in the alert zone",
                gone("low", on + 10, "detection"),
                false,
            ),
            ("another camera", elsewhere, false),
        ] {
            let dir = TestDir::new();
            let going = Going::default();
            going.lock().unwrap().0 = vec![open_alert(&id, on - 30, &["owner"])];
            let (mut agent, mut events) = leaving(&going, false, &dir).await;
            agent.remember(Memory {
                analysis_since: Some(on),
                ..agent.memory.clone()
            });
            assert!(look_again(&mut agent, &mut events).await);
            assert!(agent.engine.open().is_none());
            going.lock().unwrap().1 = vec![track];
            assert!(look_again(&mut agent, &mut events).await);
            assert_eq!(agent.engine.open().is_some(), counts, "{what}");
        }
    }

    #[tokio::test]
    async fn without_an_ai_a_detection_in_an_open_alert_counts_when_detections_do() {
        for detections in [true, false] {
            let dir = TestDir::new();
            let began = now() - 60;
            let going = Going::default();
            let mut low = tracked("new", "person", now(), now());
            low["data"]["max_severity"] = "detection".into();
            let alert = open_alert(&format!("{began}.5-a"), began, &["owner"]);
            *going.lock().unwrap() = (vec![alert], vec![low]);
            let (mut agent, mut events) = leaving(&going, false, &dir).await;
            agent.config.detections = detections;
            assert!(look_again(&mut agent, &mut events).await);
            assert_eq!(agent.engine.open().is_some(), detections);
        }
    }

    #[tokio::test]
    async fn without_an_ai_a_new_alert_is_taken_while_frigate_cannot_say_who_is_there() {
        for (owner, broken) in [("owner", vec![json!("broken")]), ("unknown", vec![])] {
            let dir = TestDir::new();
            let began = now() - 60;
            let going = Going::default();
            let old = format!("{began}.5-a");
            let (mut agent, mut events) = leaving(&going, false, &dir).await;
            let new = format!("{}.5-b", now());
            let mut alert = open_alert(&new, now(), &["thief"]);
            alert["camera"] = "yard".into();
            *going.lock().unwrap() = (vec![open_alert(&old, began, &[owner]), alert], broken);
            for failed in 1..=3 {
                assert!(look_again(&mut agent, &mut events).await);
                let incident = agent.engine.open().expect("the new alert is taken");
                assert_eq!(incident.cameras, ["yard"]);
                assert_eq!(agent.catch_up.failed, failed);
                let wait = agent.catch_up.due.unwrap() - Instant::now();
                assert!(wait > Duration::from_secs(1) && wait <= CATCH_UP_RETRY_MOST);
                assert_eq!(agent.faults.contains_key("alerts"), failed == 3);
            }
            going.lock().unwrap().1 = vec![tracked("thief", "person", now(), now())];
            assert!(look_again(&mut agent, &mut events).await);
            let incident = agent.engine.open().unwrap();
            assert_eq!(incident.cameras, ["yard", "gate"]);
            assert!(agent.catch_up.due.is_none());
            assert!(!agent.faults.contains_key("alerts"));
        }
    }

    #[test]
    fn no_picture_from_before_incident_analysis_counts() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.set_controls(agent.controls.clone());
        assert!(agent.memory.analysis_since.is_some());
        agent.change_controls(|controls| controls.analysis = false);
        assert_eq!(agent.on_guard_since(), None, "a request looks back");
        agent.change_controls(|controls| controls.analysis = true);
        agent.remember(Memory {
            analysis_since: Some(1000),
            ..agent.memory.clone()
        });
        agent.change_home(&Config {
            home: home::Home::default(),
            ..home_config()
        });
        let (mut agent, _events) = still_agent(&dir);
        agent.set_controls(agent.controls.clone());
        assert_eq!(agent.on_guard_since(), Some(1000), "also after a restart");
        arm(&mut agent, "armed_away");
        assert!(agent.on_guard_since() > Some(1000), "the alarm goes first");
    }

    #[tokio::test]
    async fn a_request_shows_the_ai_no_picture_from_before_incident_analysis() {
        for just_on in [true, false] {
            let dir = TestDir::new();
            let (mut agent, mut events) = guarding(&dir);
            let (base, _) = server(|_| JPEG.into()).await;
            let reply = crate::security::testing::answer("no", "none").to_string();
            let reply = json!({ "choices": [{ "message": { "content": reply } }] }).to_string();
            let (ai, _) = server(move |_| reply.clone().into_bytes()).await;
            agent.config.frigate_url = Some(base);
            agent.config.ai.url = ai;
            agent.change_controls(|controls| controls.analysis = false);
            agent.change_controls(|controls| controls.analysis = true);
            if !just_on {
                agent.remember(Memory {
                    analysis_since: Some(now() - 3600),
                    ..agent.memory.clone()
                });
            }
            let on = agent.on_guard_since().unwrap();
            agent.layout = Some(Layout {
                cameras: vec!["gate".into()],
                ..Layout::default()
            });
            agent.request(&Request {
                cameras: vec!["gate".into()],
                minutes: 10,
                ..request("Gate beam")
            });
            while agent.engine.open().unwrap().stills.len() < 4 {
                agent.start_fetch();
                let event = within("a picture", events.recv()).await;
                agent.handle(event);
            }
            let stills = &agent.engine.open().unwrap().stills;
            assert!(stills.iter().any(|still| still.shows + 300 < now()));
            let check = next_check(&mut agent, now());
            agent.ask(check, None, now());
            let package = loop {
                if let Event::Checked(_, checked) = within("the check", events.recv()).await {
                    break checked.package.unwrap();
                }
            };
            assert!(!package.stills.is_empty());
            let earlier = package.stills.iter().any(|still| still.shows < now() - 300);
            assert_eq!(earlier, !just_on);
            assert!(package.stills.iter().all(|still| still.shows >= on));
        }
    }

    #[tokio::test]
    async fn only_a_refusal_of_a_topic_the_agent_needs_ends_its_connection() {
        const NEEDED: &str = "ruru/0123456789ab/security/request";
        const STATUS: &str = "frigate/available";
        for refused in [STATUS, NEEDED] {
            let (port, _published, publish) = broker_refusing(refused).await;
            let connection = Connection {
                host: "127.0.0.1".into(),
                port,
                ..Connection::default()
            };
            let (sender, mut events) = unbounded_channel();
            let task = tokio::spawn(connect(
                7,
                connection,
                "ruru".into(),
                "ruru/availability".into(),
                vec![NEEDED.into(), "frigate/reviews".into()],
                STATUS.into(),
                sender,
            ));
            let first = within("an answer", events.recv()).await;
            if refused == NEEDED {
                let Event::Down(7, Some(why)) = first else {
                    panic!("it went on without a topic it needs");
                };
                assert!(why.contains("broker permissions"), "{why}");
            } else {
                assert!(matches!(first, Event::Up(7, _)), "it stays connected");
                publish.send((NEEDED.into(), "hello".into())).unwrap();
                let Event::Heard(7, heard) = within("a message", events.recv()).await else {
                    panic!("the connection ended");
                };
                assert_eq!(heard.topic, NEEDED);
            }
            task.abort();
        }
    }

    #[test]
    fn an_alarm_that_home_assistant_no_longer_has_is_a_fault_and_counts_as_off() {
        const PANEL: &str = "alarm_control_panel.home";
        let states = |event: serde_json::Value| Heard::States(event);
        let whole = |state: &str| json!({ "a": { PANEL: { "s": state } } });
        for renamed_while_connected in [true, false] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            agent.change_controls(|controls| controls.analysis = false);
            let mut at = now();
            agent.heard_home(Heard::Up);
            agent.heard_home(states(whole("armed_away")));
            agent.input(alert("1.a", "gate", "person"));
            let check = next_check(&mut agent, at);
            if renamed_while_connected {
                agent.heard_home(states(json!({ "r": [PANEL] })));
            } else {
                agent.heard_home(Heard::Down("gone".into()));
                agent.watch_alarm(at + 1000);
                agent.heard_home(Heard::Up);
                at += 1000;
                agent.watch_alarm(at);
                agent.heard_home(states(json!({ "a": {} })));
            }
            agent.watch_alarm(at);
            agent.watch_alarm(at + 179);
            assert!(!agent.faults.contains_key("alarm") && agent.armed());
            agent.watch_alarm(at + 180);
            assert!(agent.faults["alarm"].contains("does not have the alarm you chose"));
            assert!(!agent.armed());
            agent.checked(&check, answered(super::super::Seen::Yes), at + 180);
            assert!(!detected(&agent, at + 180));
            assert!(agent.due(at + 300).is_empty(), "nothing is watched");

            agent.heard_home(Heard::Down("gone".into()));
            agent.watch_alarm(at + 181);
            assert!(agent.faults.contains_key("alarm"), "it is still gone");
            agent.heard_home(Heard::Up);
            agent.heard_home(states(whole("armed_home")));
            agent.watch_alarm(at + 182);
            assert!(!agent.faults.contains_key("alarm") && agent.armed());
            let (agent, _events) = still_agent(&dir);
            assert!(agent.armed());
        }
    }

    #[test]
    fn an_alarm_without_a_state_for_minutes_is_a_fault_and_keeps_its_last_state() {
        for (last, word) in [("armed_away", " on,"), ("disarmed", " off,")] {
            for silent in ["unavailable", "unknown"] {
                let dir = TestDir::new();
                let (mut agent, _events) = guarding(&dir);
                let at = now();
                agent.heard_home(Heard::Up);
                agent.heard_home(alarm(last));
                agent.watch_alarm(at);
                for (after, state) in [(100, silent), (200, last), (300, silent)] {
                    agent.heard_home(alarm(state));
                    agent.watch_alarm(at + after);
                }
                agent.watch_alarm(at + 479);
                assert!(!agent.faults.contains_key("alarm"), "a short gap");
                agent.watch_alarm(at + 480);
                assert!(agent.faults["alarm"].contains(word));
                assert_eq!(agent.armed(), last == "armed_away");
                assert_eq!(agent.memory.alarm.as_deref(), Some(last));
                let mut config = home_config();
                config.home.alarm = "alarm_control_panel.new".into();
                agent.change_home(&config);
                agent.config = config;
                agent.watch_alarm(at + 481);
                assert!(!agent.faults.contains_key("alarm"), "another one is chosen");
            }
        }
    }

    #[test]
    fn a_threat_is_detected_for_sixty_seconds_after_the_last_confirmation() {
        use super::super::Seen::{No, Unclear, Yes};
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.input(alert("1.a", "gate", "person"));
        let start = now();
        let check = next_check(&mut agent, start);
        agent.controls.analysis = false;
        agent.checked(&check, answered(Yes), start);
        assert!(!detected(&agent, start), "both are off");

        agent.heard_home(alarm("armed_home"));
        let mut at = start + 60;
        for person in [No, Unclear] {
            let check = next_check(&mut agent, at);
            agent.checked(&check, answered(person), at);
            assert!(!detected(&agent, at));
            at += 5;
        }
        let check = next_check(&mut agent, at);
        agent.checked(&check, answered(Yes), at + 200);
        at += 200;
        assert!(detected(&agent, at), "a late answer counts");
        assert!(detected(&agent, at + 59) && !detected(&agent, at + 60));
        let attributes = &agent.threatened.as_ref().unwrap().attributes;
        assert_eq!(attributes["where"], "Gate");
        assert_eq!(attributes["what"], "person");
        let check = next_check(&mut agent, at + 50);
        agent.checked(&check, answered(Yes), at + 55);
        assert!(detected(&agent, at + 114) && !detected(&agent, at + 115));
        agent.heard_home(alarm("disarmed"));
        assert!(!detected(&agent, at + 56));
        agent.heard_home(alarm("armed_home"));
        assert!(!detected(&agent, at + 57), "it takes a new confirmation");
        let (agent, _events) = still_agent(&dir);
        assert!(agent.threatened.is_none(), "off after a restart");
    }

    #[test]
    fn while_analysis_is_on_whoever_is_confirmed_is_detected() {
        use super::super::{
            Place,
            Seen::{No, Unclear, Yes},
            Threat,
        };
        for (home, camera, wanted) in [
            (home::Home::default(), "street", true),
            (home_config().home, "gate", true),
            (home_config().home, "street", false),
        ] {
            let dir = TestDir::new();
            let config = Config {
                home,
                ..home_config()
            };
            Files::at(&dir.0).save_config(&config).unwrap();
            let (mut agent, _events) = still_agent(&dir);
            agent.input(alert("1.a", camera, "person"));
            let mut at = now();
            for person in [No, Unclear] {
                let check = next_check(&mut agent, at);
                agent.checked(&check, answered(person), at);
                assert!(!detected(&agent, at));
                at += 60;
            }
            let check = next_check(&mut agent, at);
            let mut car = answered(No);
            if let Ok(assessed) = &mut car.result {
                assessed.result.threat = Some(Threat::None);
                let sighting = assessed.result.sighting.as_mut().unwrap();
                sighting.vehicle = Yes;
                sighting.vehicle_where = Place::OnProperty;
                sighting.vehicle_moving = Yes;
            }
            agent.checked(&check, car, at);
            assert_eq!(detected(&agent, at), wanted, "{camera}");
            assert_eq!(agent.memory.confirmed, None, "no alarm is on");
            agent.follow_settings();
            assert_eq!(detected(&agent, at + 59), wanted, "it stays on");
            assert!(!detected(&agent, at + 60));

            at += 60;
            let check = next_check(&mut agent, at);
            agent.change_controls(|controls| controls.analysis = false);
            assert!(!detected(&agent, at), "off at once");
            agent.change_controls(|controls| controls.analysis = true);
            assert!(!detected(&agent, at), "it takes a new confirmation");
            agent.checked(&check, answered(Yes), at);
            assert!(!detected(&agent, at), "asked before it was turned on");
        }
    }

    #[test]
    fn only_pictures_from_the_current_armed_period_detect_a_threat() {
        use super::super::Seen::Yes;
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.heard_home(alarm("arming"));
        agent.input(alert("1.a", "gate", "person"));
        let mut at = now();
        let check = next_check(&mut agent, at);
        agent.checked(&check, answered(Yes), at);
        assert!(detected(&agent, at), "analysis is on");
        agent.heard_home(alarm("armed_away"));
        assert!(!detected(&agent, at), "confirmed before it was armed");
        agent.heard_home(alarm("disarmed"));
        at += 60;
        let failed = || Checked {
            result: Err(Failure::Ai("It timed out.".into())),
            package: Some(Arc::new(Package {
                requests: 0,
                stills: Vec::new(),
                evidence: "the owner leaves".into(),
            })),
        };
        for state in ["armed_away", "armed_home"] {
            let check = next_check(&mut agent, at);
            agent.checked(&check, failed(), at);
            at += 60;
            assert!(next_check(&mut agent, at).package.is_some());
            agent.checked(&check, failed(), at);
            agent.heard_home(alarm("disarmed"));
            agent.heard_home(alarm(state));
            at += 60;
            let check = next_check(&mut agent, at);
            assert!(check.alarm && check.package.is_none(), "{state}");
            agent.heard_home(alarm("disarmed"));
            agent.heard_home(alarm(state));
            agent.checked(&check, answered(Yes), at);
            assert!(!detected(&agent, at), "asked before {state}");
            at += 60;
        }
        let check = next_check(&mut agent, at);
        agent.checked(&check, answered(Yes), at);
        assert!(detected(&agent, at));
        assert!(agent.memory.armed_since.is_some());
    }

    #[test]
    fn a_report_is_only_for_what_was_confirmed() {
        use super::super::Seen::{Unclear, Yes};
        for (person, reported) in [(Unclear, false), (Yes, true)] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            agent.engine.ai = true;
            agent.input(alert("1.a", "gate", "person"));
            let id = agent.engine.open().unwrap().id.clone();
            assert!(agent.save());
            let check = next_check(&mut agent, now());
            agent.checked(&check, answered(person), now());
            agent.engine.drop_reviews(now(), |_| false);
            while let Some((id, shot)) = agent.engine.next_shot(now()) {
                agent.engine.shot_failed(&id, &shot, false, now());
            }
            agent.engine.tick(now() + 3600, &[]);
            assert!(agent.engine.open().is_none());
            assert!(agent.save());
            assert!(agent.store.load(&id).unwrap().ended.is_some());
            assert_eq!(agent.store.load_report(&id).is_ok(), reported);
        }
    }

    #[test]
    fn a_sensor_no_longer_chosen_is_forgotten() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        let mut config = home_config();
        config.home.entities = vec!["lock.shed".into(), "cover.gate".into()];
        agent.change_home(&config);
        agent.config = config.clone();
        agent.input(alert("1.a", "gate", "person"));
        for state in ["closed", "open"] {
            agent.heard_home(Heard::States(json!({ "a": {
                "lock.shed": { "s": state }, "cover.gate": { "s": state },
            } })));
        }
        agent.engine.note_activity(agent.activity.since(0), false);
        assert_eq!(agent.engine.open().unwrap().activity.len(), 2);
        let check = next_check(&mut agent, now());
        config.home.entities.remove(0);
        agent.change_home(&config);
        assert_eq!(agent.activity.since(0).len(), 1);
        assert_eq!(agent.engine.open().unwrap().activity[0].what, "Gate");
        assert!(!agent.checks.is_current(&check));
    }

    #[test]
    fn a_message_s_close_up_still_loads_after_a_restart() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.input(alert("1.a", "gate", "person"));
        let id = agent.engine.open().unwrap().id.clone();
        agent.save();
        let token = agent.store.save_still(&id, JPEG).unwrap();
        let check = next_check(&mut agent, now());
        let mut checked = answered(super::super::Seen::Yes);
        if let Ok(assessed) = &mut checked.result {
            assessed.stills.push(Still {
                token: token.clone(),
                camera: "gate".into(),
                shows: now(),
                saved: now(),
                close: true,
            });
        }
        agent.checked(&check, checked, now());
        agent.save();
        let (agent, _events) = still_agent(&dir);
        assert!(agent.index.has(&token));
    }

    #[test]
    fn only_the_same_entry_delay_stays_ruru_s_own() {
        use crate::security::testing::{House, by};
        const PANEL: &str = "alarm_control_panel.home";
        const OWN: &str = "binary_sensor.ruru_threat_detected";
        const DOOR: &str = "binary_sensor.door";
        let run = |what: &str, seen: &[(&str, Option<&str>)], missed: &[(&str, Option<&str>)]| {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            let mut house = House::default();
            let mut at = now() as f64 - 100.0;
            let mut write = |state: &str, open: Option<&str>| {
                at += 5.0;
                let open = open.map_or(serde_json::Value::Null, |id| json!({ id: "open" }));
                let context = String::leak(format!("{what} {at}"));
                let all = house.write(
                    PANEL,
                    state,
                    json!({ "open_sensors": open }),
                    by(context),
                    at,
                );
                (all, house.all())
            };
            let (_, all) = write("armed_away", None);
            agent.heard_home(Heard::States(all));
            agent.remember(Memory {
                confirmed: Some(now()),
                ..agent.memory.clone()
            });
            agent.heard_home(Heard::States(write("pending", Some(OWN)).0));
            agent.remember(Memory {
                confirmed: Some(now() - 100),
                ..agent.memory.clone()
            });
            for (state, open) in seen {
                agent.heard_home(Heard::States(write(state, *open).0));
            }
            let mut all = None;
            for (state, open) in missed {
                all = Some(write(state, *open).1);
            }
            if let Some(all) = all {
                agent.heard_home(Heard::Down("gone".into()));
                agent.heard_home(Heard::States(all.clone()));
                agent.heard_home(Heard::States(all));
            }
            if agent.memory.alarm.as_deref() == Some("pending") {
                let open = seen
                    .last()
                    .or(missed.last())
                    .map_or(Some(OWN), |last| last.1);
                agent.heard_home(Heard::States(write("triggered", open).0));
            }
            agent.engine.open().is_none()
        };
        let own = ("triggered", Some(OWN));
        let anew = [("disarmed", None), ("armed_away", None)];
        assert!(run("it ran out", &[own], &[]));
        assert!(run("a gap in it", &[], &[("pending", Some(OWN))]));
        for (last, what) in [
            (("triggered", Some(DOOR)), "another sensor in a gap"),
            (own, "the same sensor in a gap, after arming again"),
            (("pending", Some(OWN)), "a later entry delay"),
        ] {
            assert!(!run(what, &[], &[&anew[..], &[last]].concat()), "{what}");
        }
        assert!(!run("it cannot be told", &[], &[own]));
        assert!(!run("another took over", &[("pending", Some(DOOR))], &[]));
        assert!(!run("another cut in", &[("triggered", Some(DOOR))], &[]));
    }

    #[test]
    fn another_sensor_s_alarm_sounds_though_someone_was_just_confirmed() {
        use crate::security::testing::{House, after, by};
        const PANEL: &str = "alarm_control_panel.home";
        const OWN: &str = "binary_sensor.ruru_on_nuc_threat_detected";
        const DOOR: &str = "binary_sensor.door";
        const BEAM: &str = "binary_sensor.beam";
        let run = |open: &[&str], delayed: bool, automated: bool| {
            let dir = TestDir::new();
            let mut config = home_config();
            config.home.entities = vec![BEAM.into()];
            Files::at(&dir.0).save_config(&config).unwrap();
            let (mut agent, _events) = still_agent(&dir);
            agent.heard_home(Heard::OneArea);
            let mut house = House::default();
            let at = now() as f64 - 30.0;
            house.write(BEAM, "off", json!({}), by("b0"), at);
            house.write(PANEL, "armed_away", json!({}), by("p0"), at);
            agent.heard_home(Heard::States(house.all()));
            agent.remember(Memory {
                confirmed: Some(now()),
                ..agent.memory.clone()
            });
            let open: serde_json::Map<_, _> =
                open.iter().map(|id| ((*id).into(), json!("on"))).collect();
            let open = json!({ "open_sensors": open });
            if delayed {
                let event = house.write(PANEL, "pending", open.clone(), by("p1"), at + 5.0);
                agent.heard_home(Heard::States(event));
            }
            let mut how = by("p2");
            if automated {
                let event = house.write(BEAM, "on", json!({}), by("b1"), at + 9.9);
                agent.heard_home(Heard::States(event));
                how = after("p2", "b1");
            }
            let event = house.write(PANEL, "triggered", open, how, at + 10.0);
            agent.heard_home(Heard::States(event));
            agent.engine.open().is_some()
        };
        for delayed in [false, true] {
            assert!(!run(&[OWN], delayed, false), "its own");
            assert!(!run(&[], delayed, false), "nobody knows which");
            assert!(run(&[DOOR], delayed, false));
            assert!(run(&[OWN, DOOR], delayed, false), "both");
        }
        assert!(run(&[], false, true), "through an automation");
    }

    #[test]
    fn an_entry_delay_never_becomes_ruru_s_own_halfway() {
        use crate::security::testing::{House, by};
        const PANEL: &str = "alarm_control_panel.home";
        let door = json!({ "open_sensors": { "binary_sensor.door": "open" } });
        let more = json!({ "open_sensors": { "binary_sensor.shed": "open" } });
        for what in [
            "a gap in it",
            "another sensor",
            "a later one after a gap",
            "begun in a gap",
            "gone off in a gap",
        ] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            let mut house = House::default();
            let at = now() as f64 - 90.0;
            house.write(PANEL, "armed_away", json!({}), by("p0"), at);
            agent.heard_home(Heard::States(house.all()));
            let event = house.write(PANEL, "pending", door.clone(), by("p1"), at + 1.0);
            if !what.ends_with("in a gap") {
                agent.heard_home(Heard::States(event));
                assert!(!agent.memory.own);
            }
            let confirmed = |agent: &mut Agent, at| {
                agent.remember(Memory {
                    confirmed: Some(at),
                    ..agent.memory.clone()
                });
            };
            confirmed(&mut agent, now());
            if what == "another sensor" {
                let event = house.write(PANEL, "pending", more.clone(), by("p2"), at + 5.0);
                agent.heard_home(Heard::States(event));
            } else {
                agent.heard_home(Heard::Down("gone".into()));
                if what == "a later one after a gap" {
                    house.write(PANEL, "armed_away", json!({}), by("p3"), at + 5.0);
                    house.write(PANEL, "pending", door.clone(), by("p4"), at + 9.0);
                }
                if what == "gone off in a gap" {
                    house.write(PANEL, "triggered", door.clone(), by("p4"), at + 9.0);
                }
                agent.heard_home(Heard::States(house.all()));
            }
            confirmed(&mut agent, now() - 100);
            if what != "gone off in a gap" {
                let event = house.write(PANEL, "triggered", door.clone(), by("p5"), at + 90.0);
                agent.heard_home(Heard::States(event));
            }
            assert!(agent.engine.open().is_some(), "{what}");
        }
    }

    #[test]
    fn a_new_alarm_after_a_gap_sounds_though_the_last_one_was_never_seen_ending() {
        use crate::security::testing::{House, by};
        const PANEL: &str = "alarm_control_panel.home";
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        let mut house = House::default();
        let mut write = |state: &str, at: f64| {
            let event = house.write(PANEL, state, json!({}), by("p"), at);
            (event, house.all())
        };
        agent.heard_home(Heard::States(write("armed_away", 1000.0).1));
        let (event, all) = write("triggered", 1010.5);
        agent.heard_home(Heard::States(event));
        let count = |agent: &Agent| agent.engine.open().unwrap().messages.len();
        let first = next_check(&mut agent, now());
        agent.checked(&first, answered(super::super::Seen::No), now());
        for _ in 0..2 {
            agent.heard_home(Heard::Down("gone".into()));
            agent.heard_home(Heard::States(all.clone()));
        }
        assert_eq!(count(&agent), 2, "it is still the same alarm");
        assert!(agent.due(now()).is_empty(), "and it was looked at");
        write("disarmed", 1020.0);
        write("armed_home", 1030.0);
        let (_, all) = write("triggered", 1040.5);
        agent.heard_home(Heard::Down("gone".into()));
        agent.heard_home(Heard::States(all.clone()));
        assert_eq!(count(&agent), 3);
        let second = next_check(&mut agent, now());
        assert!(second.alarm && second.package.is_none());
        agent.heard_home(Heard::States(all.clone()));
        assert_eq!(count(&agent), 3, "once");
        let mut old = serde_json::to_value(&agent.memory).unwrap();
        old.as_object_mut().unwrap().remove("sounded");
        agent.memory = serde_json::from_value(old).unwrap();
        agent.heard_home(Heard::States(all));
        assert_eq!(count(&agent), 4, "an older Ruru did not note which");
    }

    #[test]
    fn a_second_alarm_is_looked_at_though_the_first_look_is_not_over() {
        use crate::security::testing::{House, by};
        const PANEL: &str = "alarm_control_panel.home";
        for gap in [false, true] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            let mut house = House::default();
            let mut write = |state: &str, at: f64| {
                let event = house.write(PANEL, state, json!({}), by("p"), at);
                (event, house.all())
            };
            agent.heard_home(Heard::States(write("armed_away", 1000.0).1));
            agent.heard_home(Heard::States(write("triggered", 1010.0).0));
            let first = next_check(&mut agent, now());
            let again = write("armed_away", 1020.0).0;
            let (event, all) = write("triggered", 1030.0);
            if gap {
                agent.heard_home(Heard::Down("gone".into()));
                agent.heard_home(Heard::States(all));
            } else {
                agent.heard_home(Heard::States(again));
                agent.heard_home(Heard::States(event));
            }
            assert!(agent.due(now()).is_empty(), "one at a time");
            agent.checked(&first, answered(super::super::Seen::No), now());
            let second = next_check(&mut agent, now());
            assert!(
                second.alarm && second.package.is_none(),
                "after a gap: {gap}"
            );
            agent.checked(&second, answered(super::super::Seen::No), now());
            assert!(agent.due(now()).is_empty());
        }
    }

    #[test]
    fn after_a_gap_only_a_confirmation_before_the_alarm_makes_it_ruru_s_own() {
        use crate::security::testing::{House, by};
        const PANEL: &str = "alarm_control_panel.home";
        let second = now() - 10;
        let exactly = |part: u64| Some(second * home::SECOND + part);
        for (confirmed_exactly, alarm, silent) in [
            (exactly(100_000), 0.9, true),
            (exactly(900_000), 0.1, false),
            (None, 0.9, false),
            (None, 1.0, true),
        ] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            let mut house = House::default();
            house.write(PANEL, "armed_away", json!({}), by("p0"), 1000.0);
            agent.heard_home(Heard::States(house.all()));
            agent.remember(Memory {
                confirmed: Some(second),
                confirmed_exactly,
                ..agent.memory.clone()
            });
            let at = second as f64 + alarm;
            house.write(PANEL, "triggered", json!({}), by("p1"), at);
            agent.heard_home(Heard::Down("gone".into()));
            agent.heard_home(Heard::States(house.all()));
            assert_eq!(
                agent.engine.open().is_none(),
                silent,
                "{confirmed_exactly:?} and {alarm}"
            );
        }
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.heard_home(alarm("armed_away"));
        agent.input(alert("1.a", "gate", "person"));
        let check = next_check(&mut agent, now());
        let before = super::super::micros();
        agent.checked(&check, answered(super::super::Seen::Yes), now());
        let kept = agent.memory.confirmed_exactly.unwrap();
        assert!((before..=super::super::micros()).contains(&kept));
        agent.heard_home(alarm("disarmed"));
        assert_eq!(agent.memory.confirmed_exactly, None);
    }

    #[test]
    fn an_entry_delay_that_ends_late_costs_only_the_name() {
        use crate::security::testing::{House, by};
        const PANEL: &str = "alarm_control_panel.home";
        for (after, title) in [(30.4, "Alarm: Front door"), (31.6, "The alarm went off")] {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            let mut house = House::default();
            let open = json!({ "binary_sensor.front_door": "open" });
            house.write(PANEL, "armed_away", json!({}), by("p0"), 1000.0);
            agent.heard_home(Heard::States(house.all()));
            let waits = json!({ "open_sensors": open.clone(), "delay": 30 });
            let event = house.write(PANEL, "pending", waits, by("p1"), 1010.0);
            agent.heard_home(Heard::States(event));
            let ends = json!({ "open_sensors": open, "delay": null });
            let event = house.write(PANEL, "triggered", ends, by("p2"), 1010.0 + after);
            agent.heard_home(Heard::States(event));
            let message = &agent.engine.open().unwrap().messages[0];
            assert_eq!((message.title.as_str(), message.priority), (title, 8));
            assert_eq!(
                message.body.contains("The sensor is not known."),
                after > 31.0
            );
            assert!(next_check(&mut agent, now()).alarm, "{title}");
        }
    }

    #[test]
    fn a_full_disk_does_not_hold_back_the_alarm() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let (url, mut messages) = server(|_| b"{}".to_vec()).await;
            save_people(&dir, &[person("kim", "Kim", &url)]);
            let (mut agent, _events) = guarding(&dir);
            let gotify = agent.receivers().remove(0).1;
            let saved = agent.files.incidents();
            fs::remove_dir_all(&saved).unwrap();
            fs::write(&saved, "in the way").unwrap();
            let request = request("Gate beam");
            let yard = ["yard".to_string()];
            agent
                .engine
                .request(&yard, &request, 1000, || "1000-ab".into());
            let people = ["kim".to_string()];
            agent.engine.tick(1010, &people);
            agent.send_message("kim", &gotify, 1010);
            assert!(agent.sending.is_empty(), "others wait until it is saved");
            agent.alarm_went_off(Alarm {
                at: 1010,
                ..Alarm::default()
            });
            agent.engine.tick(1010, &people);
            agent.send_message("kim", &gotify, 1010);
            let message = within("the alarm", messages.recv()).await;
            assert!(message.contains("The alarm went off"));
            assert!(agent.faults.contains_key("storage"));
        });
    }

    #[test]
    fn only_an_alarm_of_another_sensor_starts_an_analysis() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.heard_home(alarm("triggered"));
        assert!(agent.engine.open().is_none(), "it was not seen going off");
        agent.heard_home(alarm("armed_away"));
        agent.remember(Memory {
            confirmed: Some(now()),
            ..agent.memory.clone()
        });
        agent.heard_home(alarm("pending"));
        agent.remember(Memory {
            confirmed: Some(now() - 100),
            ..agent.memory.clone()
        });
        agent.heard_home(alarm("triggered"));
        assert!(agent.engine.open().is_none(), "Ruru's own");
        agent.heard_home(alarm("armed_away"));
        agent.heard_home(alarm("triggered"));
        let check = next_check(&mut agent, now());
        let cameras = vec!["gate".to_string(), "yard".into()];
        let subject = Subject::Scan {
            cameras,
            alarm: true,
        };
        assert_eq!((&check.subject, check.alarm), (&subject, true));
        assert_eq!(agent.engine.open().unwrap().messages.len(), 1);
        for (camera, named) in [(None, "Gate, Yard"), (Some("yard"), "Yard")] {
            let mut checked = answered(super::super::Seen::Yes);
            if let Ok(assessed) = &mut checked.result {
                assessed.result.camera = camera.map(Into::into);
            }
            agent.checked(&check, checked, now());
            let attributes = &agent.threatened.as_ref().unwrap().attributes;
            assert_eq!(attributes["where"], named);
        }
    }

    #[test]
    fn one_message_says_the_ai_is_lost_and_one_that_it_is_back() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.heard_home(alarm("armed_away"));
        agent.input(alert("1.a", "gate", "person"));
        let mut at = now();
        let failed = || Checked {
            result: Err(Failure::Ai("No answer.".into())),
            package: None,
        };
        let count = |agent: &Agent| agent.engine.open().unwrap().messages.len();
        for _ in 0..3 {
            let check = next_check(&mut agent, at);
            agent.checked(&check, failed(), at);
            assert_eq!(count(&agent), 1);
            assert!(agent.faults.contains_key("ai") && !detected(&agent, at));
            at += 60;
        }
        let check = next_check(&mut agent, at);
        agent.checked(&check, answered(super::super::Seen::No), at);
        assert_eq!(count(&agent), 2);
        assert!(!agent.faults.contains_key("ai"));
    }

    fn notices(agent: &Agent) -> Vec<(u8, String)> {
        let messages = &agent.engine.open().unwrap().messages;
        let notices = messages.iter().filter(|m| m.kind == Kind::Notice);
        notices
            .map(|m| (m.priority, format!("{}\n{}", m.title, m.body)))
            .collect()
    }

    fn pictured(agent: &Agent, check: &Check, cameras: &[&str], at: u64) -> Arc<Package> {
        let picture = |camera: &&str| Still {
            token: agent.store.save_still(&check.incident, JPEG).unwrap(),
            camera: (*camera).into(),
            shows: at,
            saved: at,
            close: false,
        };
        Arc::new(Package {
            stills: cameras.iter().map(picture).collect(),
            evidence: String::new(),
            requests: 0,
        })
    }

    fn saw(agent: &Agent, check: &Check, cameras: &[&str], at: u64) -> Checked {
        Checked {
            package: Some(pictured(agent, check, cameras, at)),
            ..answered(super::super::Seen::No)
        }
    }

    fn no_pictures() -> Checked {
        Checked {
            result: Err(Failure::Pictures("There was no picture to assess.".into())),
            package: None,
        }
    }

    fn check_of(agent: &mut Agent, camera: &str, at: u64) -> Check {
        agent.checks.follow(agent.engine.open());
        let subject = Subject::Camera(camera.into());
        let mut due = agent.due(at).into_iter();
        let check = due.find(|check| check.subject == subject).unwrap();
        agent.checks.begun(&check, at);
        check
    }

    #[test]
    fn a_loss_of_pictures_rings_once_and_each_other_failure_once_more() {
        let dir = TestDir::new();
        let (mut agent, _events) = guarding(&dir);
        agent.heard_home(alarm("armed_away"));
        agent.input(alert("1.a", "gate", "person"));
        agent.input(alert("1.b", "yard", "person"));
        agent.save();
        let mut at = now();
        for camera in ["gate", "gate", "yard", "gate"] {
            let check = check_of(&mut agent, camera, at);
            agent.checked(&check, no_pictures(), at);
            assert_eq!(notices(&agent).len(), 1, "one failure of Frigate");
            at += 60;
        }
        let (priority, said) = notices(&agent).remove(0);
        assert_eq!(priority, 8);
        assert!(
            said.contains("Frigate gives no pictures of Gate."),
            "{said}"
        );

        for _ in 0..2 {
            let check = check_of(&mut agent, "gate", at);
            let refused = Checked {
                result: Err(Failure::Ai("OpenAI refused the key.".into())),
                package: None,
            };
            agent.checked(&check, refused, at);
            let notices = notices(&agent);
            assert_eq!(notices.len(), 2, "another failure is not hidden");
            assert!(notices[1].0 == 8 && notices[1].1.contains("OpenAI refused the key."));
            at += 60;
        }

        let check = check_of(&mut agent, "gate", at);
        let seen = saw(&agent, &check, &["gate"], at);
        agent.checked(&check, seen, at);
        assert_eq!(notices(&agent).len(), 2, "the yard is still not checked");
        at += 60;
        let check = check_of(&mut agent, "gate", at);
        agent.checked(&check, no_pictures(), at);
        assert_eq!(
            notices(&agent).len(),
            3,
            "the gate worked and is lost again"
        );
        for camera in ["gate", "yard"] {
            at += 60;
            let check = check_of(&mut agent, camera, at);
            let seen = saw(&agent, &check, &[camera], at);
            agent.checked(&check, seen, at);
        }
        let told = notices(&agent);
        assert_eq!(told.len(), 4);
        assert!(told[3].0 < 8 && told[3].1.contains("again"));
    }

    #[test]
    fn a_full_disk_does_not_hold_back_that_the_cameras_are_not_checked() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let (url, mut messages) = server(|_| b"{}".to_vec()).await;
            save_people(&dir, &[person("kim", "Kim", &url)]);
            let (mut agent, _events) = guarding(&dir);
            let gotify = agent.receivers().remove(0).1;
            agent.heard_home(alarm("armed_away"));
            let saved = agent.files.incidents();
            fs::remove_dir_all(&saved).unwrap();
            fs::write(&saved, "in the way").unwrap();
            let yard = ["yard".to_string()];
            let first = request("Gate beam");
            agent
                .engine
                .request(&yard, &first, now(), || Store::new_id(now()));
            let people = ["kim".to_string()];
            agent.engine.tick(now() + 10, &people);
            agent.input(alert("1.a", "gate", "person"));
            assert!(!agent.save());
            let check = check_of(&mut agent, "gate", now());
            agent.ask(check, None, now());
            let mut events = _events;
            within("the check", async {
                loop {
                    let event = events.recv().await?;
                    let over = matches!(event, Event::Checked(..));
                    agent.handle(event);
                    if over {
                        return Some(());
                    }
                }
            })
            .await;
            agent.engine.tick(now() + 10, &people);
            for _ in 0..2 {
                agent.send_message("kim", &gotify, now() + 10);
            }
            let message = within("the message", messages.recv()).await;
            assert!(message.contains("cannot check the cameras"), "{message}");
            assert!(message.contains("could not be saved"), "{message}");
            assert!(!message.contains("deleted"), "{message}");
        });
    }

    #[test]
    fn a_used_up_hour_rings_once_until_there_is_room_to_check_again() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let (mut agent, mut events) = guarding(&dir);
            let reply = json!({ "choices": [{ "message": { "content":
                crate::security::testing::answer("no", "none").to_string() } }] })
            .to_string();
            let (ai, _asked) = server(move |_| reply.clone().into_bytes()).await;
            agent.config.ai.url = ai;
            agent.controls.analysis = true;
            agent.heard_home(alarm("armed_away"));
            agent.input(alert("1.a", "gate", "person"));
            agent.input(alert("1.b", "street", "person"));
            agent.save();
            let mut at = now();
            let mut told = Vec::new();
            for (camera, used) in [
                ("gate", 60),
                ("street", 60),
                ("gate", 59),
                ("gate", 60),
                ("street", 60),
                ("gate", 20),
                ("gate", 21),
            ] {
                let times = vec![now() - 60; used];
                let bytes = serde_json::to_vec(&times).unwrap();
                fs::write(agent.files.alarm_usage(), bytes).unwrap();
                let mut check = check_of(&mut agent, camera, at);
                check.package = Some(pictured(&agent, &check, &[camera], at));
                let turn = (camera == "street")
                    .then(|| assess::take_turn(&agent.files, at).ok())
                    .flatten();
                agent.ask(check, turn, at);
                within("the check", async {
                    loop {
                        let event = events.recv().await?;
                        let over = matches!(event, Event::Checked(..));
                        agent.handle(event);
                        if over {
                            return Some(());
                        }
                    }
                })
                .await;
                agent.watch_limit(now());
                let fault = agent.problems().join(" ").contains("60 alarm checks");
                told.push((notices(&agent).len(), fault));
                at += 120;
            }
            assert_eq!(
                told,
                [
                    (1, true),
                    (1, true),
                    (1, true),
                    (1, true),
                    (1, true),
                    (2, false),
                    (2, false)
                ]
            );
            let told = notices(&agent);
            assert!(told[0].0 == 8 && told[0].1.contains("The limit of 60 alarm checks"));
            assert!(told[1].0 < 8 && told[1].1.contains("again"));
        });
    }

    async fn frigate_lists(agent: &mut Agent, cameras: &str) {
        let config = format!("{{\"cameras\":{cameras}}}");
        let (url, _) = server(move |_| config.clone().into_bytes()).await;
        let layout = frigate::layout(&agent.http, &url).await.unwrap();
        agent.handle(Event::Layout(agent.layout_generation(), Ok(layout)));
        agent.drive();
    }

    #[test]
    fn a_camera_frigate_no_longer_has_is_a_fault_until_it_is_back_or_chosen_again() {
        async_runtime::block_on(async {
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            agent.config.cameras = vec!["drive".into()];
            let faults = |agent: &Agent| agent.problems().join(" ");
            let all = r#"{"gate":{},"yard":{"enabled":false},"drive":{}}"#;
            frigate_lists(&mut agent, all).await;
            assert!(!faults(&agent).contains("no longer"), "turned off is there");

            let renamed = r#"{"front_gate":{},"yard":{},"lane":{}}"#;
            frigate_lists(&mut agent, renamed).await;
            let said = faults(&agent);
            assert!(said.contains("no longer has Gate, chosen under Alarm cameras"));
            assert!(said.contains("no longer has Drive, chosen under What to watch"));
            agent.config.cameras = vec!["lane".into()];
            agent.drive();
            assert!(!faults(&agent).contains("What to watch"), "chosen again");

            frigate_lists(&mut agent, all).await;
            agent.config.cameras = Vec::new();
            frigate_lists(&mut agent, "{}").await;
            let failed = Err("no answer".to_string());
            agent.handle(Event::Layout(agent.layout_generation(), failed));
            agent.drive();
            assert!(!faults(&agent).contains("no longer"), "no list, no fault");
            assert_eq!(agent.layout.as_ref().unwrap().cameras, ["drive", "gate"]);
        });
    }

    #[test]
    fn an_alarm_looks_at_every_camera_when_none_of_its_own_are_left() {
        async_runtime::block_on(async {
            for (listed, looked_at) in [
                (r#"{"front_gate":{},"yard":{}}"#, vec!["yard"]),
                (r#"{"front_gate":{},"lane":{}}"#, vec!["front_gate", "lane"]),
            ] {
                let dir = TestDir::new();
                let (mut agent, _events) = guarding(&dir);
                frigate_lists(&mut agent, listed).await;
                agent.heard_home(alarm("armed_away"));
                agent.heard_home(alarm("triggered"));
                assert_eq!(agent.engine.open().unwrap().cameras, looked_at);
                let check = next_check(&mut agent, now());
                assert!(check.alarm);
            }
            let dir = TestDir::new();
            let (mut agent, _events) = guarding(&dir);
            agent.config.home.cameras = Vec::new();
            agent.heard_home(alarm("armed_away"));
            agent.heard_home(alarm("triggered"));
            let body = &agent.engine.open().unwrap().messages[0].body;
            assert!(body.contains("Look at the cameras."), "{body}");
            assert!(!body.contains("Cameras:"), "none are known: {body}");
        });
    }

    #[test]
    fn an_armed_alert_goes_from_frigate_to_the_sensor_and_its_own_alarm_adds_nothing() {
        async_runtime::block_on(async {
            for (person, wanted) in [("yes", "ON"), ("unclear", "OFF")] {
                let mut stand = stand(None).await;
                let reply = json!({ "choices": [{ "message": { "content":
                    crate::security::testing::answer(person, "medium").to_string() } }] })
                .to_string();
                let (ai, mut asked) = server(move |_| reply.clone().into_bytes()).await;
                let first = json!({ "a": {
                    "alarm_control_panel.home": { "s": "armed_away", "a": {} },
                    "binary_sensor.gate": { "s": "off", "a": { "friendly_name": "Side gate" } },
                } });
                let ha = crate::security::testing::home_assistant(first).await;
                let mut config = stand.files.config().unwrap();
                config.home = home_config().home;
                config.home.url = ha.url.clone();
                config.home.entities = vec!["binary_sensor.gate".into()];
                config.home.cameras = vec!["front_door".into()];
                config.ai = home_config().ai;
                config.ai.url = ai;
                stand.files.save_config(&config).unwrap();
                stand
                    .files
                    .change_controls(|controls| controls.analysis = false)
                    .unwrap();
                let agent = tokio::spawn(serve(stand.files.clone()));
                stand.hear("detected/availability", "online").await;
                within("the alarm's state", async {
                    while stand.files.memory().alarm.is_none() {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    Some(())
                })
                .await;
                ha.send
                    .send(json!({ "c": { "binary_sensor.gate": { "+": { "s": "on" } } } }))
                    .unwrap();
                tokio::time::sleep(Duration::from_millis(100)).await;
                stand
                    .publish
                    .send(("frigate/reviews".into(), review("new")))
                    .unwrap();
                let question = within("the question", asked.recv()).await;
                assert!(question.contains("Work out what happened."));
                assert!(question.contains("Side gate"));
                stand.hear("threat/state", "medium").await;
                if wanted == "ON" {
                    stand.hear("detected/state", "ON").await;
                    let message = within("the message", stand.messages.recv()).await;
                    assert!(
                        message.contains("Medium threat: ") && message.contains("\"priority\":8")
                    );
                    ha.send
                        .send(json!({ "c": { "alarm_control_panel.home": { "+": { "s": "triggered" } } } }))
                        .unwrap();
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    assert!(asked.try_recv().is_err(), "no second analysis");
                    assert!(stand.messages.try_recv().is_err());
                } else {
                    within("another try", asked.recv()).await;
                    assert!(stand.messages.try_recv().is_err());
                    ha.send
                        .send(json!({ "c": { "alarm_control_panel.home": { "+": { "s": "triggered" } } } }))
                        .unwrap();
                    let message = within("the alarm", stand.messages.recv()).await;
                    assert!(message.contains("The alarm went off"));
                }
                agent.abort();
            }
        });
    }

    #[test]
    fn with_no_alarm_chosen_a_confirmation_still_reaches_the_sensor() {
        async_runtime::block_on(async {
            let mut stand = stand(None).await;
            let reply = json!({ "choices": [{ "message": { "content":
                crate::security::testing::answer("yes", "none").to_string() } }] })
            .to_string();
            let (ai, _asked) = server(move |_| reply.clone().into_bytes()).await;
            let mut config = stand.files.config().unwrap();
            config.ai = home_config().ai;
            config.ai.url = ai;
            stand.files.save_config(&config).unwrap();
            let agent = tokio::spawn(serve(stand.files.clone()));
            stand.hear("detected/availability", "online").await;
            tokio::time::sleep(Duration::from_millis(1500)).await;
            stand
                .publish
                .send(("frigate/reviews".into(), review("new")))
                .unwrap();
            stand.hear("detected/state", "ON").await;
            stand
                .files
                .change_controls(|controls| controls.analysis = false)
                .unwrap();
            stand.hear("detected/state", "OFF").await;
            agent.abort();
        });
    }

    #[test]
    fn an_alarm_names_its_sensor_everywhere_but_to_the_ai() {
        use crate::security::{
            incidents,
            testing::{House, after, by, home_assistant},
        };
        const PANEL: &str = "alarm_control_panel.home";
        const BEAM: &str = "binary_sensor.gate_beam";
        const DOOR: &str = "binary_sensor.driveway_person_occupancy";
        let run = async |delayed: bool, named: &str| {
            let mut stand = stand(None).await;
            let reply = json!({ "choices": [{ "message": { "content":
                crate::security::testing::answer("no", "none").to_string() } }] })
            .to_string();
            let (ai, mut asked) = server(move |_| reply.clone().into_bytes()).await;
            let beam = json!({ "friendly_name": "Main gate beam" });
            let at = now() as f64 - 60.0;
            let mut house = House::default();
            house.write(BEAM, "off", beam.clone(), by("b0"), at);
            house.write(
                PANEL,
                "armed_night",
                json!({ "open_sensors": null }),
                by("p0"),
                at,
            );
            let ha = home_assistant(house.all()).await;
            let mut config = stand.files.config().unwrap();
            config.home = home_config().home;
            config.home.url = ha.url.clone();
            config.home.entities = vec![BEAM.into()];
            config.home.cameras = vec!["front_door".into()];
            config.ai = home_config().ai;
            config.ai.url = ai;
            stand.files.save_config(&config).unwrap();
            let files = stand.files.clone();
            let remembers = async |what: &str, known: fn(&Memory) -> bool| {
                within(what, async {
                    while !known(&files.memory()) {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    Some(())
                })
                .await;
            };
            let mut agent = tokio::spawn(serve(stand.files.clone()));
            remembers("the alarm's state", |memory| memory.alarm.is_some()).await;
            if delayed {
                let open = json!({ "open_sensors": { DOOR: "open" }, "delay": 30 });
                let event = house.write(PANEL, "pending", open.clone(), by("p1"), at + 10.0);
                ha.send.send(event).unwrap();
                remembers("the entry delay", |memory| memory.pending.is_some()).await;
                agent.abort();
                let _ = agent.await;
                *ha.first.lock().unwrap() = house.all();
                agent = tokio::spawn(serve(stand.files.clone()));
                tokio::time::sleep(Duration::from_millis(300)).await;
                let event = house.write(PANEL, "triggered", open, by("p2"), at + 40.0);
                ha.send.send(event).unwrap();
            } else {
                let on = house.write(BEAM, "on", beam, by("b1"), at + 10.0);
                ha.send.send(on).unwrap();
                let none = json!({ "open_sensors": null });
                let event = house.write(PANEL, "triggered", none, after("p1", "b1"), at + 10.1);
                ha.send.send(event).unwrap();
            }
            let message = within("the message", stand.messages.recv()).await;
            assert!(
                message.contains(&format!("\"title\":\"Alarm: {named}\"")),
                "{message}"
            );
            assert!(message.contains("\"priority\":8"));
            assert!(!message.contains("binary_sensor"));
            let question = within("the question", asked.recv()).await;
            assert!(question.contains("The alarm went off"));
            assert!(!question.contains("Driveway person occupancy"));
            assert!(!question.contains("Alarm: ") && !question.contains("binary_sensor"));
            let listed = incidents::list(&stand.files).unwrap();
            let page = incidents::open(&stand.files, &listed[0].id).unwrap();
            for shown in [json!(listed[0]), json!(page)] {
                assert_eq!(
                    shown["startedBy"],
                    json!({
                        "kind": "alarm", "camera": null, "mode": "night", "what": null,
                        "sensors": [{ "name": named, "at": at as u64 + 10 }],
                    })
                );
                assert!(!shown.to_string().contains("binary_sensor"));
            }
            agent.abort();
        };
        async_runtime::block_on(async {
            tokio::join!(
                run(false, "Main gate beam"),
                run(true, "Driveway person occupancy"),
            );
        });
    }
}
