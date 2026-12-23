use std::{collections::BTreeMap, fs, time::Duration};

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
    Assessment, What, assess,
    brief::{self, Brief},
    config::{Config, Connection, Controls, Files},
    frigate::{self, Layout, MAX_STILL, PastReview, Severity, StillError, Track},
    gotify,
    incident::{Assessed, Delivery, Engine, Response, Shot, Still},
    links,
    live::Live,
    now, render,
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

enum Event {
    Up(u64, AsyncClient),
    Down(u64, Option<String>),
    Acked(u64),
    Heard(u64, Publish),
    Shot(u64, Result<Vec<u8>, StillError>),
    Delivered(String, Result<(), String>),
    Assessed(u64, Box<Assessed>),
    Layout(u64, Result<Layout, String>),
    Review(String, bool),
    History(String, Result<Vec<PastReview>, String>, Vec<Track>),
    Drafted(u64, Progress),
    Written(u64, Box<Written>),
    Reported(String, Result<(), String>),
    Mailed(Result<(), String>),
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
    task: JoinHandle<()>,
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
    asking: Option<Asking>,
    checking: bool,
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
}

type Status = (bool, Option<String>, BTreeMap<String, String>);

async fn connect(
    generation: u64,
    connection: Connection,
    id: String,
    availability: String,
    subscriptions: Vec<String>,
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
                            if ack.return_codes.contains(&SubscribeReasonCode::Failure) {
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
                    for still in &incident.stills {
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
                let engine = Engine::resume(saved, started);
                (engine, Reporter::resume(reports), index)
            })
            .map_err(|err| format!("Could not read the saved incidents: {err}"))
            .and_then(|(engine, reporter, index)| {
                Ok(Self {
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
                    asking: None,
                    checking: false,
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
        if self.controls.analysis && !controls.analysis {
            self.engine.drop_reviews(now());
        }
        self.controls = controls;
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

    fn stop_asking(&mut self) {
        if let Some(asking) = self.asking.take() {
            asking.task.abort();
        }
        self.engine.assessment_dropped();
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
            Event::Assessed(sequence, assessed) => {
                if self.asking.as_ref().is_some_and(|a| a.sequence == sequence)
                    && let Some(asking) = self.asking.take()
                {
                    let failed = assessed.result.threat.is_none();
                    self.fault("ai", failed.then(|| assessed.result.why.clone()));
                    self.engine.assessed(&asking.incident, *assessed, now());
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
            Event::Mailed(result) => {
                if let Some(id) = self.mailing.take() {
                    self.reporter.mailed(&id, result.is_ok(), now());
                    self.fault("mail", result.err());
                }
            }
        }
    }

    fn layout_generation(&self) -> u64 {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        self.config.frigate_url.hash(&mut hasher);
        hasher.finish()
    }

    fn input(&mut self, input: Input) {
        let now = now();
        match input {
            Input::Review(event) => {
                self.engine.notice(&event, now);
                let wanted = match event.severity {
                    Severity::Alert => self.config.alerts,
                    Severity::Detection => self.config.detections,
                };
                let chosen =
                    self.config.cameras.is_empty() || self.config.cameras.contains(&event.camera);
                if self.controls.analysis && wanted && chosen {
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
                self.engine
                    .request(&cameras, request, now, || Store::new_id(now));
                self.fault("request", None);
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
                self.engine.shot_failed(&incident, &shot, err.unreachable);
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
                };
                self.engine.shot_saved(&incident, &shot, still);
                if shot.at.is_none() {
                    self.picture = Some(jpeg);
                    self.fault("still", None);
                }
                self.fault("storage", None);
            }
            Err(err) => {
                self.engine.shot_failed(&incident, &shot, false);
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
            self.engine.tick(now, &ids);
            self.start_fetch();
            self.start_assessment(now);
            self.join_report();
            for (person, gotify) in &receivers {
                self.send_message(person, gotify, now);
            }
            self.save();
            self.drive_reports(now, &receivers, &ids);
        }
        self.save();
        self.tell(now);
        self.publish_states();
        self.report();
    }

    fn send_message(&mut self, person: &str, gotify: &Gotify, now: u64) {
        if self.sending.contains_key(person) {
            return;
        }
        let Some((id, index, message)) = self.engine.start_send(person, now) else {
            return;
        };
        if !self.save() {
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
            && let Some((id, _)) = self.engine.next_shot()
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
        let doing = self.doing();
        if self
            .live
            .update(now, self.saved, doing, self.draft.as_ref())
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
                    Ok(_) => frigate::tracks(&http, &base, &cameras, from, to).await,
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
            None => render::gotify(&report, links),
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
        let mail = self.config.reports.mail.clone();
        async_runtime::spawn(async move {
            let result = match super::library::letter(&files, &report) {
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
        let Some(report) = self.reporter.wants_words().cloned() else {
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
        let live_first = self.config.ai.chosen()
            && !self.reporter.is_next()
            && self.engine.assessment_due(now).is_some();
        if self.asking.is_some() || live_first {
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
            task,
        });
    }

    fn follow_deletions(&mut self) {
        for id in self.reporter.ids() {
            if !self.store.has(&id) {
                self.forget_report(&id);
            }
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
        let next = self.engine.next_shot();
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

    fn start_assessment(&mut self, now: u64) {
        let ai = self.config.ai.clone();
        if !ai.chosen() {
            self.stop_asking();
            self.fault("ai", None);
            return;
        }
        let Some(incident) = self.engine.assessment_due(now) else {
            return;
        };
        let id = incident.id.clone();
        let stills = assess::choose(incident);
        let refused = |why| Assessed {
            result: Assessment::failed(now, why, String::new()),
            evidence: String::new(),
            stills: Vec::new(),
        };
        if stills.is_empty() {
            let why = "There was no picture to assess.".into();
            self.engine.assessed(&id, refused(why), now);
            return;
        }
        if incident.assessments.is_empty()
            && let Some(unchecked) = self.unchecked.take()
        {
            let report = self.writing.as_ref().map(|w| w.incident.clone());
            self.stop_writing();
            self.fault("report", None);
            if let Some(report) = report {
                self.reporter.written(&report, *unchecked);
            }
            return;
        }
        if self.reporter.is_next() {
            return;
        }
        let evidence = assess::evidence(incident, now);
        let turn = match assess::take_turn(&self.files, now) {
            Ok(turn) => turn,
            Err(assess::Refused::Busy) => {
                if let Some(writing) = &self.writing
                    && writing.what == What::Writing
                    && self.reporter.interrupt(&writing.incident)
                {
                    self.stop_writing();
                }
                return;
            }
            Err(assess::Refused::Spent(why)) => {
                self.engine.assessed(&id, refused(why), now);
                return;
            }
        };
        self.engine.assessment_begun(&id, now);
        self.reporter.went_after();
        self.generation += 1;
        let sequence = self.generation;
        let (files, events, texts) = (self.files.clone(), self.events.clone(), self.config.texts());
        let (incident, pictures) = (id.clone(), stills.len());
        let task = async_runtime::spawn(async move {
            let assessed = assess::assess(turn, ai, files, texts, incident, evidence, stills).await;
            let _ = events.send(Event::Assessed(sequence, Box::new(assessed)));
        });
        self.asking = Some(Asking {
            sequence,
            incident: id,
            pictures,
            what: What::Looking,
            task,
        });
    }

    fn publish_states(&mut self) {
        let problems = self.problems();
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

const CLEANED: &str = "#cleaned";

fn replaced() -> bool {
    std::env::current_exe().is_ok_and(|path| path.to_string_lossy().ends_with(" (deleted)"))
}

pub fn run(files: Files) -> Result<(), String> {
    if async_runtime::block_on(serve(files))? {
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
                    return Ok(std::path::Path::new("/usr/bin/ruru").exists());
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
        incident::Verdict,
        store::TestDir,
        testing::{broker, server},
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
            let answer = json!({
                "seen": "Someone forces the door.", "why": "It looks like a break-in.",
                "threat": "high", "confidence": "medium",
            });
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
            hear("threat/attributes", "break-in").await;
            let first = within("the alert", messages.recv()).await;
            assert!(first.contains("Alert at Front door"));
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
                    "id": "r", "camera": "yard", "start_time": started, "end_time": null,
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
            let request = crate::security::testing::request("Gate beam");
            agent
                .engine
                .request(&["yard".into()], &request, start, || id.clone());
            while let Some((_, shot)) = agent.engine.next_shot() {
                let still = Still {
                    token: agent.store.save_still(&id, JPEG).unwrap(),
                    camera: "yard".into(),
                    shows: shot.at.unwrap_or(start),
                    saved: start,
                };
                agent.engine.shot_saved(&id, &shot, still);
            }
            agent.engine.tick(start, &[]);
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
                task: async_runtime::spawn(std::future::pending()),
            });
            agent.handle(Event::Drafted(1, Progress::Checking(Box::new(draft))));
            agent.start_assessment(start);
            assert!(agent.writing.is_none(), "a new incident goes first");
            assert!(agent.reporter.last().unwrap().written.is_some());

            let mut report = crate::security::report::tests::finished();
            report.written = None;
            report.stills.clear();
            let waiting = report.id.clone();
            agent.reporter.add(report);
            agent.reporter.events(&waiting, Ok(Vec::new()), Vec::new());

            agent.start_assessment(start);
            agent.start_writing(start);
            assert!(agent.asking.is_some() && agent.writing.is_none());
            let failed = within("the failure", events.recv()).await;
            agent.handle(failed);
            assert!(agent.asking.is_none() && agent.faults.contains_key("ai"));

            assert!(agent.engine.assessment_due(start + 60).is_some());
            agent.start_assessment(start + 60);
            agent.start_writing(start + 60);
            assert!(agent.asking.is_none() && agent.writing.is_some());
            agent.start_assessment(start + 61);
            assert!(agent.writing.is_some(), "it is not interrupted either");
            let written = within("the report", events.recv()).await;
            agent.handle(written);
            assert_eq!(agent.reporter.last().unwrap().level(), "Not assessed");
            agent.start_assessment(start + 62);
            assert!(agent.asking.is_some(), "then the live one again");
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
            let request = crate::security::testing::request("Gate beam");
            let cameras = ["yard".to_string()];
            agent
                .engine
                .request(&cameras, &request, start, || id.clone());
            agent.tell(start);
            assert_eq!(what(&id), Some((What::Pictures, 0)));
            let (_, shot) = agent.engine.next_shot().unwrap();
            let still = Still {
                token: agent.store.save_still(&id, JPEG).unwrap(),
                camera: "yard".into(),
                shows: start,
                saved: start,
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
            let request = crate::security::testing::request("Gate beam");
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
            assert_eq!(sent[1]["title"], "Ended: gate beam");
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
        let request = crate::security::testing::request("Gate beam");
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
        let request = crate::security::testing::request("Gate beam");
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
            let request = crate::security::testing::request("Gate beam");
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
            let request = crate::security::testing::request("Gate beam");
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
}
