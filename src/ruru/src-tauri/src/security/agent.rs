//! The service: one loop that hears MQTT, moves the incident on, and starts
//! one still, one message and one assessment at a time. Everything slow runs in a task that
//! reports back to the loop.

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
    Assessment, assess,
    config::{Config, Connection, Controls, Files},
    frigate::{self, Layout, MAX_STILL, Severity, StillError},
    gotify::{self, Gotify},
    incident::{Assessed, Engine, Response, Shot, Still},
    links, now, setup,
    store::Store,
    wire::{Input, Request, Wire},
};
use crate::mqtt::{client, discovery::Message, topics::Topics};

const QOS: QoS = QoS::AtLeastOnce;
/// The largest message taken in, as for the wall.
const MAX_INCOMING: usize = 1024 * 1024;
const QUEUE: usize = 128;
/// How often Frigate's cameras and groups are read again.
const LAYOUT_EVERY: Duration = Duration::from_secs(10 * 60);
const LAYOUT_RETRY: Duration = Duration::from_secs(30);
/// How long a review may be silent before Frigate is asked about it.
const REVIEW_SILENCE: u64 = 60;
/// How long stopping waits for a message on its way out, inside the unit's
/// `TimeoutStopSec`.
const STOP_WAIT: Duration = Duration::from_secs(11);
/// Asks systemd for a start on the updated program. The unit names it too.
const RESTART: i32 = 75;

/// What the agent's tasks tell its loop.
enum Event {
    /// Connected and subscribed.
    Up(u64, AsyncClient),
    /// The connection ended: because Ruru asked, or with an error.
    Down(u64, Option<String>),
    /// The broker took one message.
    Acked(u64),
    Heard(u64, Publish),
    Shot(u64, Result<Vec<u8>, StillError>),
    Delivered(Result<(), String>),
    Assessed(u64, Box<Assessed>),
    Layout(u64, Result<Layout, String>),
    Review(String, bool),
}

/// The MQTT connection for one saved [`Connection`].
struct Link {
    generation: u64,
    connection: Connection,
    wire: Wire,
    client: Option<AsyncClient>,
    /// Messages the broker has not acknowledged.
    unacked: usize,
    /// Disconnecting on purpose, once everything is acknowledged: closing
    /// the socket sooner can lose what the broker has not read.
    closing: bool,
    /// That disconnect empties what the agent retained.
    forgetting: bool,
    task: JoinHandle<()>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// The still being fetched.
struct Fetch {
    sequence: u64,
    incident: String,
    shot: Shot,
    task: JoinHandle<()>,
}

/// The AI being asked.
struct Asking {
    sequence: u64,
    incident: String,
    task: JoinHandle<()>,
}

struct Agent {
    files: Files,
    config: Config,
    controls: Controls,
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
    sending: Option<(String, usize)>,
    asking: Option<Asking>,
    checking: bool,
    /// The live still Home Assistant should show, until it is published.
    picture: Option<Vec<u8>>,
    published: BTreeMap<String, String>,
    faults: BTreeMap<&'static str, String>,
    index: links::Index,
    links: Option<(String, JoinHandle<()>)>,
    links_retry: Instant,
    next_prune: u64,
    status: Option<(bool, Option<String>)>,
}

/// Keeps one connection up, reporting to the loop, until Ruru disconnects or
/// the task is aborted.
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
                // A new client's queue is empty, so this cannot fail.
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
                            // Let the broker close first, or it could miss the
                            // goodbye and publish the last will.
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

    /// Disconnects once the broker has everything.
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
        let store = Store::open(files.incidents())
            .map_err(|err| format!("Could not open the saved incidents: {err}"))?;
        let started = now();
        store
            .prune(started, None)
            .and_then(|()| store.load_all())
            .map(|saved| {
                let index = links::Index::default();
                for incident in &saved {
                    for still in &incident.stills {
                        let path = store.still_path(&incident.id, &still.token);
                        index.add(still.token.clone(), path, still.saved);
                    }
                }
                index.expire(started);
                (Engine::resume(saved, started), index)
            })
            .map_err(|err| format!("Could not read the saved incidents: {err}"))
            .and_then(|(engine, index)| {
                Ok(Self {
                    layout: fs::read(files.layout())
                        .ok()
                        .and_then(|bytes| serde_json::from_slice(&bytes).ok()),
                    files,
                    config,
                    controls,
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
                    sending: None,
                    asking: None,
                    checking: false,
                    picture: None,
                    published: BTreeMap::new(),
                    faults: BTreeMap::new(),
                    index,
                    links: None,
                    links_retry: Instant::now(),
                    next_prune: started + 3600,
                    status: None,
                })
            })
    }

    fn gotify(&self) -> Option<Gotify> {
        (!self.config.gotify_url.is_empty() && !self.config.gotify_token.is_empty()).then(|| {
            Gotify {
                url: self.config.gotify_url.clone(),
                token: self.config.gotify_token.clone(),
            }
        })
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

    /// Follows what Settings changed. Returns `false` once the agent is off
    /// and Home Assistant has forgotten it.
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
                self.config = config;
                self.fault("settings", None);
            }
            Err(err) => self.fault("settings", Some(err)),
        }
        if let Ok(controls) = self.files.controls() {
            self.set_controls(controls);
        }
        let wanted = self.config.connection.clone();
        if !self.config.enabled {
            self.engine.abandon(now());
            self.picture = None;
            self.stop_fetch();
            self.stop_asking();
            if self.link.is_none() {
                if wanted.is_none() || self.link_cleaned() {
                    return !self.retire();
                }
                // Connect only to clean up.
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
                    // Never connected, so there is nothing to say goodbye to.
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

    /// Whether the last connection ended with its cleanup done.
    fn link_cleaned(&self) -> bool {
        self.published.contains_key(CLEANED)
    }

    /// Turns the service off for good, unless it was turned on again
    /// meanwhile.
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

    /// Says goodbye on a live connection, first emptying what it retained
    /// when `forget`. Returns whether there was one.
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

    fn handle(&mut self, event: Event) {
        match event {
            Event::Up(generation, client) => {
                if let Some(link) = self.link.as_mut().filter(|l| l.generation == generation) {
                    link.client = Some(client);
                    link.unacked = 0;
                    self.published.clear();
                    self.fault("broker", None);
                }
            }
            Event::Acked(generation) => {
                if let Some(link) = self.link.as_mut().filter(|l| l.generation == generation) {
                    link.unacked = link.unacked.saturating_sub(1);
                    link.finish();
                }
            }
            Event::Down(generation, error) => {
                if self
                    .link
                    .as_ref()
                    .is_some_and(|link| link.generation == generation)
                {
                    self.published.clear();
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
            Event::Delivered(result) => {
                if let Some((id, index)) = self.sending.take() {
                    self.engine.sent(&id, index, result.is_ok(), now());
                    self.fault("gotify", result.err());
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
        }
    }

    /// Tells answers from an earlier Frigate address apart.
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
            Input::Analyse => self.request(&Request::from_controls(&self.controls)),
            Input::Response(answer) => {
                let response = Response {
                    response: answer.response,
                    at: now,
                };
                let result = if let Some(incident) = self.engine.get_mut(&answer.incident) {
                    incident.responses.push(response);
                    Ok(())
                } else {
                    self.store.load(&answer.incident).and_then(|mut incident| {
                        incident.responses.push(response);
                        self.store.save(&incident)
                    })
                };
                self.fault(
                    "request",
                    result
                        .err()
                        .map(|err| format!("A response could not be saved: {err}")),
                );
            }
            Input::Analysis(on) => self.change_controls(|controls| controls.analysis = on),
            Input::Minutes(minutes) => self.change_controls(|controls| controls.minutes = minutes),
            Input::Target(target) => {
                if super::wire::targets(self.layout.as_ref(), &self.controls).contains(&target) {
                    self.change_controls(|controls| controls.target = target);
                }
            }
            // Announce everything again.
            Input::HomeAssistantStarted => self.published.clear(),
        }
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

    fn fetched(&mut self, fetch: Fetch, result: Result<Vec<u8>, StillError>) {
        let Fetch { incident, shot, .. } = fetch;
        let jpeg = match result {
            Ok(jpeg) => jpeg,
            Err(err) => {
                self.engine.shot_failed(&incident, &shot, err.unreachable);
                // A missing recording is ordinary; a missing live view is not.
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

    /// Moves everything on after an event or a tick.
    fn drive(&mut self) {
        let now = now();
        if self.config.enabled {
            let gotify = self.gotify();
            self.engine.tick(now, gotify.is_some());
            self.start_fetch();
            self.start_assessment(now);
            if self.sending.is_none()
                && let Some(gotify) = gotify
                && let Some((id, index, message)) = self.engine.start_send(now)
            {
                // Written down as on its way before it can arrive.
                if self.save() {
                    let links = &self.config.link_address;
                    let body =
                        gotify::payload(&message, (!links.is_empty()).then_some(links.as_str()));
                    let (http, events) = (self.gotify_http.clone(), self.events.clone());
                    async_runtime::spawn(async move {
                        let result = gotify::send(&http, &gotify, &body).await;
                        let _ = events.send(Event::Delivered(result));
                    });
                    self.sending = Some((id, index));
                } else {
                    self.engine.sent(&id, index, false, now);
                }
            }
        }
        self.save();
        self.publish_states();
        self.report();
    }

    /// Saves what changed, returning whether it all was.
    fn save(&mut self) -> bool {
        let mut error = None;
        for incident in self.engine.take_changed() {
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

    /// Fetches the next still. A live one takes over from a recording being
    /// decoded, which waits its turn again.
    fn start_fetch(&mut self) {
        let Some(base) = self.config.frigate_url.clone() else {
            return;
        };
        let Some((incident, shot)) = self.engine.next_shot() else {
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

    /// Asks the AI about the open incident when it is time.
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
        let evidence = assess::evidence(incident, now);
        let turn = match assess::take_turn(&self.files, now) {
            Ok(turn) => turn,
            // Settings is trying something; the next tick asks again.
            Err(assess::Refused::Busy) => return,
            Err(assess::Refused::Spent(why)) => {
                self.engine.assessed(&id, refused(why), now);
                return;
            }
        };
        self.engine.assessment_begun(&id, now);
        self.generation += 1;
        let sequence = self.generation;
        let (files, events, texts) = (self.files.clone(), self.events.clone(), self.config.texts());
        let incident = id.clone();
        let task = async_runtime::spawn(async move {
            let assessed = assess::assess(turn, ai, files, texts, incident, evidence, stills).await;
            let _ = events.send(Event::Assessed(sequence, Box::new(assessed)));
        });
        self.asking = Some(Asking {
            sequence,
            incident: id,
            task,
        });
    }

    fn publish_states(&mut self) {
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
        let fault = (!self.faults.is_empty())
            .then(|| self.faults.values().cloned().collect::<Vec<_>>().join(" "));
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
        messages.push(Message::retained(link.wire.topic("availability"), "online"));
        for message in messages {
            if self.published.get(&message.topic) == Some(&message.payload) {
                continue;
            }
            // A full queue is tried again on the next tick.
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
    }

    /// Tells Settings how the agent is doing.
    fn report(&mut self) {
        let connected = self.link.as_ref().is_some_and(|link| link.client.is_some());
        let message = if self.config.enabled {
            self.faults.values().next().cloned()
        } else {
            Some("Waiting for the broker, to remove the agent from Home Assistant.".into())
        };
        let status = (connected, message);
        if self.status.as_ref() != Some(&status) {
            setup::write_status(status.0, status.1.as_deref());
            self.status = Some(status);
        }
    }

    /// Runs once a second. Returns `false` when the agent is done.
    async fn tick(&mut self) -> bool {
        if !self.follow_settings() {
            return false;
        }
        let time = now();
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
            if let Err(err) = self.store.prune(time, open.as_deref()) {
                eprintln!("Ruru security agent: old incidents were not deleted: {err}");
            }
        }
        self.drive();
        true
    }

    /// Starts, moves or stops the link server as Settings asks.
    async fn serve_links(&mut self) {
        let wanted = if self.config.enabled {
            self.config.link_address.clone()
        } else {
            String::new()
        };
        if self.links.as_ref().is_some_and(|(at, _)| *at != wanted) {
            if let Some((_, task)) = self.links.take() {
                task.abort();
                // Let go of the port before it is asked for again.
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

    /// Waits for a message on its way out, so it is not sent again after the
    /// restart, then says goodbye.
    async fn stop(mut self, events: &mut UnboundedReceiver<Event>) {
        self.stop_fetch();
        self.stop_asking();
        let deadline = Instant::now() + STOP_WAIT;
        while self.sending.is_some() {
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
        }
    }
}

/// A key in `published`, which no topic can be, marking that the broker has
/// forgotten the agent.
const CLEANED: &str = "#cleaned";

/// Whether an update replaced this program while it ran.
fn replaced() -> bool {
    std::env::current_exe().is_ok_and(|path| path.to_string_lossy().ends_with(" (deleted)"))
}

/// Runs the service until it is stopped or turned off.
pub fn run(files: Files) -> Result<(), String> {
    if async_runtime::block_on(serve(files))? {
        std::process::exit(RESTART);
    }
    Ok(())
}

/// The loop. Returns whether to start again on an updated program.
async fn serve(files: Files) -> Result<bool, String> {
    let (sender, mut events) = unbounded_channel();
    let mut agent = Agent::open(files, sender)?;
    let mut stop = signal(SignalKind::terminate()).map_err(|err| err.to_string())?;
    let mut ticker = tokio::time::interval(Duration::from_secs(1));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            Some(event) = events.recv() => {
                agent.handle(event);
                // Take in all that is waiting before acting on it.
                while let Ok(event) = events.try_recv() {
                    agent.handle(event);
                }
                agent.drive();
            }
            _ = ticker.tick() => {
                if !agent.tick().await {
                    agent.save();
                    setup::clear_status();
                    return Ok(false);
                }
                if replaced() {
                    agent.stop(&mut events).await;
                    // Removing the package leaves nothing to start again.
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
    use crate::security::{
        store::TestDir,
        testing::{broker, server},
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
            // Larger than Ruru's other MQTT clients would send.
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

            // A restart picks the incident up and sends nothing again.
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
            resumed.tick(now(), true);
            assert!(resumed.open().is_some() && resumed.start_send(now()).is_none());

            // Home Assistant's switch is kept for Settings to show.
            publish
                .send((topic("command/analysis"), "OFF".into()))
                .unwrap();
            hear(topic("analysis/state"), Some(b"OFF")).await;
            assert!(!files.controls().unwrap().analysis);

            // Turned off, it takes its entities away and finishes.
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
}
