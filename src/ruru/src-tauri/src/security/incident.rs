//! What an incident is and how it moves on: opened by a Frigate review or a
//! request, joined by more cameras, ended once it has been quiet. No clock,
//! network or files here; the agent passes the time in and carries out the
//! shots and messages this asks for.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};

pub use super::Verdict;
use super::brief::{self, Brief, Words};
use super::frigate::{ReviewEvent, Severity, Stage};
use super::report::Report;
use super::wire::Request;
use super::{Assessment, Threat, assess::choose};
use crate::mqtt::discovery::camera_label;

/// How long nothing may happen before an incident ends, in seconds.
pub const QUIET: u64 = 120;
/// The shortest time between two messages about one incident, in seconds.
const UPDATE_GAP: u64 = 60;
/// How often the cameras that still see something are looked at, in seconds.
const LOOK_GAP: u64 = 60;
/// How long a message waits for a picture from each camera it names, in
/// seconds.
const PICTURE_WAIT: u64 = 3;
/// The most stills of one camera taken in one look.
pub const STILLS_A_LOOK: u64 = 4;
/// Repeat looks stop once an incident has this many stills.
const MAX_STILLS: usize = 400;
/// The most cameras one incident follows.
const MAX_CAMERAS: usize = crate::settings::MAX_TILES;
/// How often a live still is tried.
const LIVE_TRIES: u8 = 3;
/// How long the last brief message waits for the report, in seconds.
const REPORT_WAIT: u64 = 120;
/// How long a review that Frigate said no more about counts as going on, in
/// seconds.
const REVIEW_LIFE: u64 = 60 * 60;
/// How long an unsent message is worth sending, in seconds.
const MESSAGE_LIFE: u64 = 24 * 60 * 60;
/// The shortest time between two assessments, in seconds.
const ASSESS_GAP: u64 = 60;
/// The most pictures one message shows.
const MAX_PICTURES: usize = 4;
/// Gotify priorities: the first alert and a threat turning high sound, the
/// rest arrive silently.
const LOUD: u8 = 8;
const SILENT: u8 = 2;

/// A still to fetch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shot {
    pub camera: String,
    /// The recorded moment, in Unix seconds, or `None` for now.
    pub at: Option<u64>,
    tries: u8,
}

impl Shot {
    /// The recorded picture of `camera` at `at`.
    pub fn recorded(camera: &str, at: u64) -> Self {
        Self {
            at: Some(at),
            ..Self::live(camera)
        }
    }

    pub fn live(camera: &str) -> Self {
        Self {
            camera: camera.into(),
            at: None,
            tries: 0,
        }
    }
}

/// A saved still. Its token names the file and its link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Still {
    pub token: String,
    pub camera: String,
    /// The moment it shows, in Unix seconds.
    pub shows: u64,
    /// When Ruru saved it, which its link's life counts from.
    pub saved: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    First,
    Update,
    Assessment,
    End,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Delivery {
    Waiting,
    /// Handed to the network. Found after a crash, it may have arrived, so it
    /// is not sent again.
    Sending,
    Sent,
    Dropped,
}

/// One message to the phones, written down before it is sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Outgoing {
    pub kind: Kind,
    pub title: String,
    /// Markdown.
    pub body: String,
    /// Tokens of the stills it shows.
    pub pictures: Vec<String>,
    pub priority: u8,
    pub delivery: Delivery,
    /// It is plain text that leaves the rest to the incident in a browser.
    #[serde(default)]
    pub brief: bool,
    /// It waits for the report until then.
    #[serde(default)]
    held_until: Option<u64>,
    created: u64,
    /// When it was sent, or dropped.
    settled: Option<u64>,
    attempts: u32,
    retry_at: u64,
}

impl Outgoing {
    fn settle(&mut self, delivery: Delivery, now: u64) {
        self.delivery = delivery;
        self.settled = Some(now);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Review {
    pub camera: String,
    pub seen: u64,
    pub ended: bool,
    /// When it began, or 0 when an older Ruru saved it.
    #[serde(default)]
    pub started: u64,
    #[serde(default)]
    pub objects: Vec<String>,
}

/// What the AI answered, with what it was shown, so the same question can be
/// asked again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assessed {
    pub result: Assessment,
    /// The words sent with the pictures.
    #[serde(default)]
    pub evidence: String,
    /// The pictures sent, in order.
    #[serde(default)]
    pub stills: Vec<Still>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response {
    pub response: Verdict,
    pub at: u64,
}

impl Response {
    /// Puts it among `given` by its time: one left for a stopped agent is
    /// taken in after newer ones, and the last is the one that counts.
    pub fn keep(self, given: &mut Vec<Self>) {
        let place = given.partition_point(|other| other.at <= self.at);
        given.insert(place, self);
    }
}

/// A request that opened or joined an incident.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asked {
    pub at: u64,
    /// How far it looks back.
    pub minutes: u8,
    pub reason: String,
}

/// One incident, as saved in its `incident.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Incident {
    pub id: String,
    pub started: u64,
    pub ended: Option<u64>,
    last_activity: u64,
    last_look: u64,
    /// Why requests were made, in order.
    pub reasons: Vec<String>,
    /// The requests themselves, for the report.
    #[serde(default)]
    pub requests: Vec<Asked>,
    pub cameras: Vec<String>,
    /// When each camera joined.
    #[serde(default)]
    pub(super) joined: BTreeMap<String, u64>,
    /// How many of `cameras` a message has named.
    announced: usize,
    severity: Option<Severity>,
    pub objects: BTreeSet<String>,
    pub(super) reviews: BTreeMap<String, Review>,
    /// Stills still to fetch.
    shots: Vec<Shot>,
    pub stills: Vec<Still>,
    pub messages: Vec<Outgoing>,
    #[serde(default)]
    pub responses: Vec<Response>,
    #[serde(default)]
    pub assessments: Vec<Assessed>,
    /// When the last assessment began.
    #[serde(default)]
    asked: u64,
    /// How many facts apart from the pictures it was told.
    #[serde(default)]
    considered: usize,
    /// The same for the one going on.
    #[serde(skip)]
    considering: Option<usize>,
}

/// Backslash-escapes what Markdown would act on, because reasons and names
/// come from outside.
pub(super) fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii_punctuation() && !matches!(c, '.' | ',' | ':' | ';' | '\'' | '"' | '?' | '%')
        {
            out.push('\\');
        }
        out.push(if c.is_control() { ' ' } else { c });
    }
    out
}

pub(super) fn names(cameras: &[String]) -> String {
    cameras
        .iter()
        .map(|camera| camera_label(camera))
        .collect::<Vec<_>>()
        .join(", ")
}

impl Incident {
    fn new(id: String, now: u64) -> Self {
        Self {
            id,
            started: now,
            ended: None,
            last_activity: now,
            last_look: now,
            reasons: Vec::new(),
            requests: Vec::new(),
            cameras: Vec::new(),
            joined: BTreeMap::new(),
            announced: 0,
            severity: None,
            objects: BTreeSet::new(),
            reviews: BTreeMap::new(),
            shots: Vec::new(),
            stills: Vec::new(),
            messages: Vec::new(),
            responses: Vec::new(),
            assessments: Vec::new(),
            asked: 0,
            considered: 0,
            considering: None,
        }
    }

    pub fn is_open(&self) -> bool {
        self.ended.is_none()
    }

    fn unsettled(&self) -> bool {
        self.messages.iter().any(|m| m.settled.is_none())
    }

    fn join(&mut self, camera: &str, now: u64) {
        if self.cameras.len() < MAX_CAMERAS && !self.cameras.iter().any(|name| name == camera) {
            self.cameras.push(camera.into());
            self.joined.insert(camera.into(), now);
            self.look(camera);
        }
    }

    fn look(&mut self, camera: &str) {
        let shot = Shot::live(camera);
        if !self
            .shots
            .iter()
            .any(|s| s.at.is_none() && s.camera == camera)
        {
            self.shots.push(shot);
        }
    }

    /// Whether `camera`'s first picture is still on its way.
    fn awaits_picture(&self, camera: &str) -> bool {
        self.shots
            .iter()
            .any(|shot| shot.at.is_none() && shot.camera == camera)
            && !self.stills.iter().any(|still| still.camera == camera)
    }

    /// The cameras already named whose pictures missed every message so far.
    fn late_pictures(&self) -> Vec<String> {
        let shown: HashSet<&str> = self
            .messages
            .iter()
            .flat_map(|message| &message.pictures)
            .filter_map(|token| self.stills.iter().find(|still| still.token == *token))
            .map(|still| still.camera.as_str())
            .collect();
        self.cameras[..self.announced]
            .iter()
            .filter(|camera| !shown.contains(camera.as_str()))
            .filter(|camera| self.stills.iter().any(|still| still.camera == **camera))
            .cloned()
            .collect()
    }

    /// The newest still of each of `cameras`, for one message.
    fn pictures(&self, cameras: &[String]) -> Vec<String> {
        cameras
            .iter()
            .filter_map(|camera| {
                self.stills
                    .iter()
                    .filter(|still| still.camera == *camera)
                    .max_by_key(|still| still.shows)
            })
            .take(MAX_PICTURES)
            .map(|still| still.token.clone())
            .collect()
    }

    fn write(&mut self, kind: Kind, title: String, body: String, pictures: Vec<String>, now: u64) {
        self.messages.push(Outgoing {
            kind,
            title,
            body,
            pictures,
            priority: if kind == Kind::First { LOUD } else { SILENT },
            delivery: Delivery::Waiting,
            brief: false,
            held_until: None,
            created: now,
            settled: None,
            attempts: 0,
            retry_at: now,
        });
        self.announced = self.cameras.len();
    }

    fn write_brief(&mut self, kind: Kind, words: Words, now: u64) -> &mut Outgoing {
        let pictures = words.picture.into_iter().collect();
        self.write(kind, words.title, words.body, pictures, now);
        let message = self.messages.last_mut().expect("just written");
        message.brief = true;
        message
    }

    /// What happened in a few words: as the AI last put it, or from the facts.
    pub fn subject(&self) -> String {
        self.assessments
            .iter()
            .rev()
            .map(|assessed| &assessed.result.title)
            .find(|title| !title.is_empty())
            .map_or_else(|| brief::facts(self), |title| brief::outside(title))
    }

    /// The last threat level the AI gave, whatever failed since.
    pub fn known_threat(&self) -> Option<Threat> {
        self.assessments
            .iter()
            .rev()
            .find_map(|assessed| assessed.result.threat)
    }

    /// Whether its last message was a brief one, which takes the report's
    /// place.
    pub fn ended_briefly(&self) -> bool {
        self.messages
            .iter()
            .any(|message| message.kind == Kind::End && message.brief)
    }

    pub fn headline(&self) -> String {
        if let Some(reason) = self.reasons.first() {
            return reason.clone();
        }
        let camera = self
            .cameras
            .first()
            .map(|c| camera_label(c))
            .unwrap_or_default();
        match self.severity {
            Some(Severity::Detection) => format!("Activity at {camera}"),
            Some(Severity::Alert) => format!("Alert at {camera}"),
            None => format!("Checking {camera}"),
        }
    }

    fn seen(&self) -> String {
        let objects = self
            .objects
            .iter()
            .map(|object| camera_label(object))
            .collect::<Vec<_>>()
            .join(", ");
        if objects.is_empty() {
            String::new()
        } else {
            format!("Frigate saw: {}.\n\n", plain(&objects))
        }
    }

    fn write_first(&mut self, now: u64) {
        let body = format!("{}Cameras: {}.", self.seen(), plain(&names(&self.cameras)));
        let pictures = self.pictures(&self.cameras);
        self.write(Kind::First, self.headline(), body, pictures, now);
    }

    fn write_update(&mut self, late: Vec<String>, now: u64) {
        let joined = self.cameras[self.announced..].to_vec();
        let mut body = self.seen();
        if !joined.is_empty() {
            body.push_str(&format!("Now also at: {}.", plain(&names(&joined))));
        }
        if !late.is_empty() {
            if !joined.is_empty() {
                body.push_str("\n\n");
            }
            body.push_str(&format!("More pictures: {}.", plain(&names(&late))));
        }
        let pictures = self.pictures(&[joined, late].concat());
        self.write(Kind::Update, self.headline(), body, pictures, now);
    }

    fn write_end(&mut self, now: u64) {
        let minutes = (now.saturating_sub(self.started) / 60).max(1);
        let body = format!(
            "{}{}Lasted {minutes} {}. Cameras: {}.",
            self.seen(),
            self.last_assessment(),
            if minutes == 1 { "minute" } else { "minutes" },
            plain(&names(&self.cameras))
        );
        let pictures = self.pictures(&self.cameras);
        let title = format!("Ended: {}", self.headline());
        self.write(Kind::End, title, body, pictures, now);
    }

    fn last_assessment(&self) -> String {
        self.assessments
            .last()
            .map(|last| {
                format!(
                    "Last assessment: {}. {}\n\n",
                    last.result.level(),
                    plain(&last.result.why)
                )
            })
            .unwrap_or_default()
    }

    /// How much is known apart from the pictures. It only grows.
    fn facts(&self) -> usize {
        self.cameras.len() + self.reviews.len() + self.objects.len() + self.reasons.len()
    }

    /// Whether to ask the AI now: when it would see something the last
    /// question did not show, or to try again after a failure. Pictures on
    /// their way first get their chance to come. Without any there is nothing
    /// to ask, which is said once.
    fn assessment_due(&self, now: u64) -> bool {
        let looked = self.joined.values().copied().fold(self.last_look, u64::max);
        self.is_open()
            && !self.messages.is_empty()
            && self.considering.is_none()
            && now >= self.asked + ASSESS_GAP
            && if self.stills.is_empty() {
                self.shots.is_empty() && self.assessments.is_empty()
            } else {
                (self.shots.is_empty() || now >= looked + PICTURE_WAIT)
                    && self.assessments.last().is_none_or(|last| {
                        last.result.threat.is_none()
                            || self.facts() > self.considered
                            || choose(self) != last.stills
                    })
            }
    }

    /// Takes in an assessment, with a message when the threat level changed.
    /// One that failed changes it to **Not assessed**; the level before that
    /// decides whether high is news.
    fn assessed(&mut self, new: Assessed, now: u64, brief: bool) {
        self.considered = self.considering.take().unwrap_or(self.facts());
        let last = self.assessments.last().map(|last| &last.result);
        let changed = last.is_none_or(|last| last.threat != new.result.threat);
        let known = self.known_threat();
        let sounds = new.result.threat == Some(Threat::High) && known != Some(Threat::High);
        // The same failure each minute is kept once.
        if new.result.threat.is_none()
            && last.is_some_and(|last| last.threat.is_none() && last.why == new.result.why)
        {
            self.assessments.pop();
        }
        if changed && brief {
            let words = brief::assessed(self, &new);
            self.write_brief(Kind::Assessment, words, now);
        } else if changed {
            let result = &new.result;
            let mut body = String::new();
            for text in [&result.seen, &result.why] {
                if !text.is_empty() {
                    body.push_str(&format!("{}\n\n", plain(text)));
                }
            }
            if let Some(confidence) = result.confidence {
                body.push_str(&format!("Confidence: {}. ", confidence.name()));
            }
            body.push_str(&format!("Cameras: {}.", plain(&names(&self.cameras))));
            let title = format!("{}: {}", result.level(), self.headline());
            // It names every camera, so those not shown yet go first. One whose
            // picture is still coming gets it in a later update.
            let mut first = self.cameras[self.announced..].to_vec();
            first.extend(self.late_pictures());
            let rest = self.cameras.iter().filter(|name| !first.contains(name));
            let order: Vec<String> = first.iter().chain(rest).cloned().collect();
            let pictures = self.pictures(&order);
            self.write(Kind::Assessment, title, body, pictures, now);
        }
        if changed
            && sounds
            && let Some(message) = self.messages.last_mut()
        {
            message.priority = LOUD;
        }
        self.assessments.push(new);
    }

    /// Moves the incident on to `now`, returning whether it changed. `alone`
    /// when Frigate reports nothing on other cameras.
    fn tick(&mut self, now: u64, brief: Option<Brief>, alone: bool) -> bool {
        if !self.is_open() {
            return false;
        }
        let mut changed = false;
        if self.messages.is_empty() {
            let waiting = self.cameras.iter().any(|name| self.awaits_picture(name));
            if waiting && now < self.started + PICTURE_WAIT {
                return false;
            }
            match brief {
                Some(brief) => {
                    let words = brief::start(self, brief, alone);
                    self.write_brief(Kind::First, words, now);
                }
                None => self.write_first(now),
            }
            changed = true;
        }
        let last = self.messages.last().and_then(|message| message.settled);
        if let Some(last) = last
            && now >= last + UPDATE_GAP
        {
            let joined = &self.cameras[self.announced..];
            let waiting = joined.iter().any(|name| {
                let since = self.joined.get(name).copied().unwrap_or_default();
                self.awaits_picture(name) && now < since + PICTURE_WAIT
            });
            // A brief message has one picture; the rest are in the incident.
            let late = if brief.is_some() {
                Vec::new()
            } else {
                self.late_pictures()
            };
            if !waiting && !(joined.is_empty() && late.is_empty()) {
                if let Some(brief) = brief {
                    let new = self.cameras[self.announced..].to_vec();
                    let since = new
                        .iter()
                        .filter_map(|camera| self.joined.get(camera))
                        .min()
                        .copied()
                        .unwrap_or(now);
                    let words = brief::joined(self, &new, since, brief);
                    self.write_brief(Kind::Update, words, now);
                } else {
                    self.write_update(late, now);
                }
                changed = true;
            }
        }
        if now >= self.last_look + LOOK_GAP && self.stills.len() < MAX_STILLS {
            let active: BTreeSet<String> = self
                .reviews
                .values()
                .filter(|review| !review.ended)
                .map(|review| review.camera.clone())
                .collect();
            if !active.is_empty() {
                self.last_look = now;
                for camera in active {
                    self.look(&camera);
                }
                changed = true;
            }
        }
        if self.shots.is_empty()
            && self.considering.is_none()
            && self.reviews.values().all(|review| review.ended)
            && now >= self.last_activity + QUIET
        {
            self.ended = Some(now);
            match brief {
                Some(brief) => {
                    let words = brief::ended(self, now);
                    self.write_brief(Kind::End, words, now).held_until =
                        brief.report.then_some(now + REPORT_WAIT);
                }
                None => self.write_end(now),
            }
            changed = true;
        }
        changed
    }
}

/// The incident that is open, if any, and ended ones with messages to send.
#[derive(Debug, Default)]
pub struct Engine {
    incidents: Vec<Incident>,
    /// Reviews of ended incidents, which never open another.
    finished: HashSet<String>,
    /// Incidents changed since [`Engine::take_changed`].
    changed: BTreeSet<String>,
    latest: Option<(String, bool)>,
    /// The newest incident's last assessment.
    assessment: Option<Assessment>,
    /// Incidents that ended since [`Engine::take_ended`].
    ended: Vec<String>,
    /// Set while a browser can open incidents, so messages are brief.
    pub brief: Option<Brief>,
    /// Frigate's reviews going on, whether they matter here or not: the
    /// camera and when each was last heard of.
    going_on: BTreeMap<String, (String, u64)>,
}

impl Engine {
    /// Picks up the saved incidents after a restart.
    pub fn resume(saved: Vec<Incident>, now: u64) -> Self {
        let mut engine = Self::default();
        let mut saved = saved;
        saved.sort_by_key(|incident| incident.started);
        for mut incident in saved {
            for message in &mut incident.messages {
                if message.delivery == Delivery::Sending {
                    message.settle(Delivery::Sent, now);
                    engine.changed.insert(incident.id.clone());
                }
            }
            engine.latest = Some((incident.id.clone(), incident.is_open()));
            engine.assessment = incident.assessments.last().map(|a| a.result.clone());
            if incident.is_open() || incident.unsettled() {
                engine.incidents.push(incident);
            } else {
                engine.finished.extend(incident.reviews.into_keys());
            }
        }
        engine
    }

    pub fn open(&self) -> Option<&Incident> {
        self.incidents.iter().find(|incident| incident.is_open())
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut Incident> {
        self.changed.insert(id.into());
        self.incidents.iter_mut().find(|incident| incident.id == id)
    }

    /// The newest incident's id and whether it is still open.
    pub fn latest(&self) -> Option<(&str, bool)> {
        self.latest.as_ref().map(|(id, open)| (id.as_str(), *open))
    }

    /// The newest incident's last assessment.
    pub fn assessment(&self) -> Option<&Assessment> {
        self.assessment.as_ref()
    }

    /// The open incident, when it is time to ask the AI about it.
    pub fn assessment_due(&self, now: u64) -> Option<&Incident> {
        self.open().filter(|incident| incident.assessment_due(now))
    }

    /// The AI is being asked. The incident stays open until it has answered.
    pub fn assessment_begun(&mut self, id: &str, now: u64) {
        if let Some(incident) = self.get_mut(id) {
            incident.asked = now;
            incident.considering = Some(incident.facts());
        }
    }

    pub fn assessed(&mut self, id: &str, new: Assessed, now: u64) {
        let brief = self.brief.is_some();
        if self.latest().is_some_and(|(latest, _)| latest == id) {
            self.assessment = Some(new.result.clone());
        }
        if let Some(incident) = self.get_mut(id) {
            if incident.considering.is_none() {
                incident.asked = now;
            }
            incident.assessed(new, now, brief);
        }
    }

    /// The AI is no longer being asked, and no answer will come.
    pub fn assessment_dropped(&mut self) {
        for incident in &mut self.incidents {
            incident.considering = None;
        }
    }

    /// The incidents that ran their course since the last call, for their
    /// reports. One that was abandoned is not among them.
    pub fn take_ended(&mut self) -> Vec<Incident> {
        let ended = std::mem::take(&mut self.ended);
        self.incidents
            .iter()
            .filter(|incident| ended.contains(&incident.id))
            .cloned()
            .collect()
    }

    /// Whether incident `id` is open or still has messages to send.
    pub fn holds(&self, id: &str) -> bool {
        self.incidents.iter().any(|incident| incident.id == id)
    }

    /// Drops an ended incident the owner deleted.
    pub fn forget(&mut self, id: &str) {
        self.incidents.retain(|incident| incident.id != id);
    }

    /// The incidents to save. Ended ones with nothing left to send are then
    /// forgotten.
    pub fn take_changed(&mut self) -> Vec<Incident> {
        let changed = std::mem::take(&mut self.changed);
        let out = self
            .incidents
            .iter()
            .filter(|incident| changed.contains(&incident.id))
            .cloned()
            .collect();
        for incident in &self.incidents {
            if !incident.is_open() {
                self.finished.extend(incident.reviews.keys().cloned());
            }
        }
        self.incidents
            .retain(|incident| incident.is_open() || incident.unsettled());
        out
    }

    fn opened(&mut self, now: u64, id: impl FnOnce() -> String) -> &mut Incident {
        let index = match self.incidents.iter().position(Incident::is_open) {
            Some(index) => index,
            None => {
                let incident = Incident::new(id(), now);
                self.latest = Some((incident.id.clone(), true));
                self.assessment = None;
                self.incidents.push(incident);
                self.incidents.len() - 1
            }
        };
        self.changed.insert(self.incidents[index].id.clone());
        &mut self.incidents[index]
    }

    /// Takes note of any review, so a message can say whether something goes
    /// on elsewhere.
    pub fn notice(&mut self, event: &ReviewEvent, now: u64) {
        self.going_on
            .retain(|_, (_, heard)| now < *heard + REVIEW_LIFE);
        if event.stage == Stage::End {
            self.going_on.remove(&event.id);
        } else {
            self.going_on
                .insert(event.id.clone(), (event.camera.clone(), now));
        }
    }

    /// The ended incident whose last message waits for its report.
    pub fn awaits_report(&self) -> Option<&str> {
        self.incidents
            .iter()
            .find(|incident| {
                incident
                    .messages
                    .iter()
                    .any(|m| m.held_until.is_some() && m.delivery == Delivery::Waiting)
            })
            .map(|incident| incident.id.as_str())
    }

    /// Joins a finished report with the last message about its incident.
    pub fn report_ready(&mut self, report: &Report) {
        let Some(incident) = self.get_mut(&report.id) else {
            return;
        };
        let words = brief::ended_with(incident, report);
        if let Some(message) = incident
            .messages
            .iter_mut()
            .find(|m| m.held_until.is_some() && m.delivery == Delivery::Waiting)
        {
            message.title = words.title;
            message.body = words.body;
            message.pictures = words.picture.into_iter().collect();
            message.held_until = None;
        }
    }

    /// Takes in a review Frigate reported on a camera the owner chose.
    pub fn review(&mut self, event: ReviewEvent, now: u64, id: impl FnOnce() -> String) {
        let known = self
            .open()
            .is_some_and(|incident| incident.reviews.contains_key(&event.id));
        let ended = event.stage == Stage::End;
        if !known
            && (ended
                || self.finished.contains(&event.id)
                || self
                    .incidents
                    .iter()
                    .any(|incident| incident.reviews.contains_key(&event.id)))
        {
            return;
        }
        let incident = self.opened(now, id);
        incident.last_activity = now;
        incident.severity = incident.severity.max(Some(event.severity));
        let started = incident
            .reviews
            .get(&event.id)
            .map(|review| review.started)
            .or_else(|| event.started())
            .unwrap_or(now);
        for object in event.objects.iter().cloned() {
            if incident.objects.len() < 16 {
                incident.objects.insert(object);
            }
        }
        incident.join(&event.camera, now);
        incident.reviews.insert(
            event.id,
            Review {
                camera: event.camera,
                seen: now,
                ended,
                started,
                objects: event.objects,
            },
        );
    }

    /// Takes in a request for `cameras`, looking back over its minutes.
    pub fn request(
        &mut self,
        cameras: &[String],
        request: &Request,
        now: u64,
        id: impl FnOnce() -> String,
    ) {
        let incident = self.opened(now, id);
        incident.last_activity = now;
        if incident.reasons.last() != Some(&request.reason) && incident.reasons.len() < 32 {
            incident.reasons.push(request.reason.clone());
        }
        if incident.requests.len() < 32 {
            incident.requests.push(Asked {
                at: now,
                minutes: request.minutes,
                reason: request.reason.clone(),
            });
        }
        let window = u64::from(request.minutes) * 60;
        let back = STILLS_A_LOOK - 1;
        for camera in cameras {
            incident.join(camera, now);
            if !incident.cameras.contains(camera) {
                continue;
            }
            incident.look(camera);
            // A repeated request does not stack a second look back.
            if incident
                .shots
                .iter()
                .any(|shot| shot.at.is_some() && shot.camera == *camera)
            {
                continue;
            }
            incident.shots.extend((1..=back).map(|step| Shot {
                camera: camera.clone(),
                at: Some(now.saturating_sub(window * step / back)),
                tries: 0,
            }));
        }
    }

    /// Stops following reviews, as when **Incident analysis** is turned off.
    pub fn drop_reviews(&mut self, now: u64) {
        if let Some(id) = self.open().map(|incident| incident.id.clone())
            && let Some(incident) = self.get_mut(&id)
        {
            for review in incident.reviews.values_mut() {
                if !review.ended {
                    review.ended = true;
                    incident.last_activity = now;
                }
            }
        }
    }

    /// Ends everything without another message, as when the agent is turned
    /// off.
    pub fn abandon(&mut self, now: u64) {
        for incident in &mut self.incidents {
            incident.ended.get_or_insert(now);
            incident.shots.clear();
            for message in &mut incident.messages {
                if message.delivery == Delivery::Waiting {
                    message.settle(Delivery::Dropped, now);
                }
            }
            self.changed.insert(incident.id.clone());
        }
        if let Some((_, open)) = &mut self.latest {
            *open = false;
        }
    }

    /// Moves the open incident on. Without anywhere to send messages they are
    /// dropped, so setting Gotify up later does not send old news.
    pub fn tick(&mut self, now: u64, gotify: bool) {
        for incident in &mut self.incidents {
            let was_open = incident.is_open();
            let alone = self
                .going_on
                .values()
                .all(|(camera, _)| incident.cameras.contains(camera));
            let mut changed = incident.tick(now, self.brief, alone);
            if was_open && !incident.is_open() {
                self.ended.push(incident.id.clone());
            }
            for message in &mut incident.messages {
                let old = now >= message.created + MESSAGE_LIFE;
                if message.delivery == Delivery::Waiting && (!gotify || old) {
                    message.settle(Delivery::Dropped, now);
                    changed = true;
                }
            }
            if changed {
                self.changed.insert(incident.id.clone());
            }
            if let Some((id, open)) = &mut self.latest
                && *id == incident.id
            {
                *open = incident.is_open();
            }
        }
    }

    /// The next still to fetch, live ones first.
    pub fn next_shot(&self) -> Option<(String, Shot)> {
        let incident = self.open()?;
        let shot = incident
            .shots
            .iter()
            .find(|shot| shot.at.is_none())
            .or_else(|| incident.shots.first())?;
        Some((incident.id.clone(), shot.clone()))
    }

    pub fn shot_saved(&mut self, id: &str, shot: &Shot, still: Still) {
        if let Some(incident) = self.get_mut(id) {
            incident.shots.retain(|waiting| waiting != shot);
            incident.stills.push(still);
        }
    }

    /// A still could not be fetched. A live one is tried again; when Frigate
    /// is `unreachable`, looking back is given up.
    pub fn shot_failed(&mut self, id: &str, shot: &Shot, unreachable: bool) {
        if let Some(incident) = self.get_mut(id) {
            incident.shots.retain(|waiting| waiting != shot);
            if shot.at.is_some() {
                if unreachable {
                    incident.shots.retain(|waiting| waiting.at.is_none());
                }
            } else if shot.tries + 1 < LIVE_TRIES {
                // To the back, so one dead camera does not hold up the rest.
                incident.shots.push(Shot {
                    tries: shot.tries + 1,
                    ..shot.clone()
                });
            }
        }
    }

    /// An open review not heard about for `age` seconds, to ask Frigate about
    /// in case its end was missed.
    pub fn stale_review(&self, now: u64, age: u64) -> Option<String> {
        self.open()?
            .reviews
            .iter()
            .filter(|(_, review)| !review.ended && now >= review.seen + age)
            .min_by_key(|(_, review)| review.seen)
            .map(|(id, _)| id.clone())
    }

    /// Frigate's answer about a review: over or still going.
    pub fn review_checked(&mut self, review: &str, ended: bool, now: u64) {
        let Some(id) = self.open().map(|incident| incident.id.clone()) else {
            return;
        };
        if let Some(incident) = self.get_mut(&id)
            && let Some(review) = incident.reviews.get_mut(review)
        {
            review.seen = now;
            if ended && !review.ended {
                review.ended = true;
                incident.last_activity = now;
            }
        }
    }

    /// The next message to send, now marked as being sent. Save it before
    /// sending. One that sounds goes ahead of anything else, and one
    /// incident's messages stay in order.
    pub fn start_send(&mut self, now: u64) -> Option<(String, usize, Outgoing)> {
        let (incident, index) = self
            .incidents
            .iter()
            .enumerate()
            .filter_map(|(incident, value)| {
                let index = value.messages.iter().position(|m| m.settled.is_none())?;
                let message = &value.messages[index];
                let ready = message.delivery == Delivery::Waiting
                    && now >= message.retry_at
                    && message.held_until.is_none_or(|until| now >= until);
                ready.then_some((message.priority != LOUD, incident, index))
            })
            .min()
            .map(|(_, incident, index)| (incident, index))?;
        let incident = &mut self.incidents[incident];
        incident.messages[index].delivery = Delivery::Sending;
        self.changed.insert(incident.id.clone());
        Some((incident.id.clone(), index, incident.messages[index].clone()))
    }

    /// How sending went. A failure is tried again after 2 seconds, doubling
    /// to a minute.
    pub fn sent(&mut self, id: &str, index: usize, delivered: bool, now: u64) {
        let Some(message) = self
            .get_mut(id)
            .and_then(|incident| incident.messages.get_mut(index))
        else {
            return;
        };
        if delivered {
            message.settle(Delivery::Sent, now);
        } else {
            message.attempts += 1;
            message.delivery = Delivery::Waiting;
            message.retry_at = now + 2u64.saturating_pow(message.attempts).min(60);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: &str, camera: &str, stage: Stage) -> ReviewEvent {
        ReviewEvent {
            id: id.into(),
            camera: camera.into(),
            severity: Severity::Alert,
            stage,
            objects: vec!["person".into()],
        }
    }

    fn request(minutes: u8) -> Request {
        Request {
            cameras: Vec::new(),
            group: None,
            minutes,
            reason: "Gate beam".into(),
        }
    }

    fn still(camera: &str, at: u64) -> Still {
        Still {
            token: format!("{camera}-{at}"),
            camera: camera.into(),
            shows: at,
            saved: at,
        }
    }

    fn take_shots(engine: &mut Engine, now: u64) -> Vec<Shot> {
        let mut taken = Vec::new();
        while let Some((id, shot)) = engine.next_shot() {
            engine.shot_saved(&id, &shot, still(&shot.camera, shot.at.unwrap_or(now)));
            taken.push(shot);
        }
        taken
    }

    fn deliver(engine: &mut Engine, now: u64) -> Vec<Outgoing> {
        let mut out = Vec::new();
        while let Some((id, index, message)) = engine.start_send(now) {
            engine.sent(&id, index, true, now);
            out.push(message);
        }
        out
    }

    #[test]
    fn an_alert_sends_a_loud_picture_then_silent_updates_and_an_end() {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        engine.tick(1000, true);
        assert!(engine.start_send(1000).is_none(), "waits for its picture");
        assert_eq!(take_shots(&mut engine, 1001).len(), 1);
        engine.tick(1001, true);
        let first = deliver(&mut engine, 1001);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].title, "Alert at Front door");
        assert_eq!(first[0].priority, 8);
        assert_eq!(first[0].pictures, ["front_door-1001"]);

        engine.review(event("r2", "garage", Stage::New), 1010, || "b".into());
        engine.review(event("r3", "yard", Stage::New), 1020, || "b".into());
        take_shots(&mut engine, 1020);
        engine.tick(1060, true);
        assert!(deliver(&mut engine, 1060).is_empty(), "once a minute");
        engine.tick(1061, true);
        let update = deliver(&mut engine, 1061);
        assert_eq!(update.len(), 1);
        assert_eq!(update[0].priority, 2);
        assert!(update[0].body.contains("Now also at: Garage, Yard."));

        for (id, camera) in [("r1", "front_door"), ("r2", "garage"), ("r3", "yard")] {
            engine.review(event(id, camera, Stage::End), 1100, || "b".into());
        }
        take_shots(&mut engine, 1100);
        engine.tick(1219, true);
        assert!(engine.open().is_some());
        engine.tick(1220, true);
        assert!(engine.open().is_none());
        let end = deliver(&mut engine, 1220);
        assert_eq!(end[0].title, "Ended: Alert at Front door");
        assert_eq!(end[0].priority, 2);
        assert_eq!(engine.latest(), Some(("a", false)));
        assert_eq!(engine.take_ended()[0].id, "a");
        assert!(engine.take_ended().is_empty(), "one report each");

        // A late word about a finished review opens nothing.
        engine.take_changed();
        engine.review(event("r1", "front_door", Stage::Update), 1230, || {
            "c".into()
        });
        assert!(engine.open().is_none());
    }

    #[test]
    fn the_first_alert_goes_without_a_picture_when_frigate_does_not_answer() {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        engine.tick(1002, true);
        assert!(deliver(&mut engine, 1002).is_empty());
        engine.tick(1003, true);
        assert!(deliver(&mut engine, 1003)[0].pictures.is_empty());

        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        while let Some((id, shot)) = engine.next_shot() {
            engine.shot_failed(&id, &shot, true);
        }
        engine.tick(1000, true);
        assert_eq!(
            deliver(&mut engine, 1000).len(),
            1,
            "nothing left to wait for"
        );
    }

    /// Fetches only the next still, as the agent does.
    fn take_shot(engine: &mut Engine, now: u64) {
        let (id, shot) = engine.next_shot().unwrap();
        engine.shot_saved(&id, &shot, still(&shot.camera, now));
    }

    #[test]
    fn the_first_alert_waits_for_each_camera_and_late_pictures_follow() {
        let cameras = ["front_door", "garage", "yard", "gate"].map(String::from);
        let mut engine = Engine::default();
        engine.request(&cameras, &request(1), 1000, || "a".into());
        for now in [1000, 1001, 1002] {
            engine.tick(now, true);
            assert!(engine.start_send(now).is_none());
            take_shot(&mut engine, now);
        }
        engine.tick(1002, true);
        assert!(engine.start_send(1002).is_none(), "the gate is missing");
        engine.tick(1003, true);
        assert_eq!(deliver(&mut engine, 1003)[0].pictures.len(), 3);
        take_shot(&mut engine, 1004);
        engine.tick(1062, true);
        assert!(deliver(&mut engine, 1062).is_empty());
        engine.tick(1063, true);
        let update = deliver(&mut engine, 1063);
        assert_eq!(update[0].pictures, ["gate-1004"]);
        assert_eq!(update[0].priority, 2);
        assert!(update[0].body.ends_with("More pictures: Gate."));
        engine.tick(1123, true);
        assert!(
            deliver(&mut engine, 1123)
                .iter()
                .all(|m| m.kind != Kind::Update)
        );

        let mut engine = Engine::default();
        engine.request(&cameras, &request(1), 1000, || "a".into());
        for _ in 0..4 {
            take_shot(&mut engine, 1001);
        }
        engine.tick(1001, true);
        assert_eq!(deliver(&mut engine, 1001)[0].pictures.len(), 4);
    }

    #[test]
    fn a_camera_that_joins_late_is_named_with_its_picture() {
        let start = || {
            let mut engine = Engine::default();
            engine.review(event("r1", "yard", Stage::New), 1000, || "a".into());
            take_shots(&mut engine, 1001);
            engine.tick(1001, true);
            deliver(&mut engine, 1001);
            engine.review(event("r2", "garage", Stage::New), 1300, || "b".into());
            engine.tick(1300, true);
            assert!(engine.start_send(1300).is_none(), "waits for its picture");
            engine
        };
        let mut engine = start();
        take_shots(&mut engine, 1301);
        engine.tick(1301, true);
        let update = deliver(&mut engine, 1301);
        assert_eq!(update[0].pictures, ["garage-1301"]);
        assert!(update[0].body.contains("Now also at: Garage."));

        let mut engine = start();
        engine.tick(1302, true);
        assert!(engine.start_send(1302).is_none());
        engine.tick(1303, true);
        let update = deliver(&mut engine, 1303);
        assert!(update[0].pictures.is_empty());
        assert!(update[0].body.contains("Now also at: Garage."));
    }

    #[test]
    fn a_request_takes_a_live_still_then_looks_back_at_most_four_a_camera() {
        let mut engine = Engine::default();
        let cameras = ["front_door".to_string(), "garage".to_string()];
        engine.request(&cameras, &request(10), 10_000, || "a".into());
        engine.request(&cameras, &request(10), 10_001, || "b".into());
        let shots = take_shots(&mut engine, 10_001);
        assert_eq!(shots.len(), 8);
        assert!(shots[..2].iter().all(|shot| shot.at.is_none()));
        let front: Vec<_> = shots
            .iter()
            .filter(|shot| shot.camera == "front_door")
            .filter_map(|shot| shot.at)
            .collect();
        assert_eq!(front, [9800, 9600, 9400]);
        engine.tick(10_001, true);
        let first = deliver(&mut engine, 10_001);
        assert_eq!(first[0].title, "Gate beam");
        assert_eq!(first[0].pictures.len(), 2);
        engine.tick(10_121, true);
        assert!(engine.open().is_none());
    }

    #[test]
    fn a_restart_resumes_the_incident_and_sends_nothing_twice() {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, true);
        engine.start_send(1000).unwrap();
        let saved = engine.take_changed();
        let text = serde_json::to_string(&saved).unwrap();
        let mut engine = Engine::resume(serde_json::from_str(&text).unwrap(), 1010);
        engine.tick(1010, true);
        assert!(deliver(&mut engine, 1010).is_empty());
        assert_eq!(engine.open().unwrap().id, "a");
        engine.review(event("r1", "front_door", Stage::End), 1020, || "b".into());
        engine.tick(1140, true);
        assert_eq!(deliver(&mut engine, 1140)[0].kind, Kind::End);
    }

    #[test]
    fn failed_sends_are_retried_in_order_and_new_first_alerts_go_ahead() {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request(1), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, true);
        let (id, index, _) = engine.start_send(1000).unwrap();
        engine.sent(&id, index, false, 1000);
        assert!(engine.start_send(1001).is_none());
        assert_eq!(engine.start_send(1002).unwrap().2.kind, Kind::First);
        engine.sent(&id, index, true, 1002);
        engine.tick(1120, true);
        engine.request(&["yard".into()], &request(1), 1121, || "b".into());
        take_shots(&mut engine, 1121);
        engine.tick(1121, true);
        let order: Vec<_> = deliver(&mut engine, 1121).iter().map(|m| m.kind).collect();
        assert_eq!(order, [Kind::First, Kind::End]);
    }

    #[test]
    fn a_review_whose_end_was_missed_is_asked_about() {
        let mut engine = Engine::default();
        engine.review(event("r1", "yard", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        assert_eq!(engine.stale_review(1059, 60), None);
        assert_eq!(engine.stale_review(1060, 60).as_deref(), Some("r1"));
        engine.review_checked("r1", false, 1060);
        engine.tick(5000, true);
        assert!(engine.open().is_some());
        take_shots(&mut engine, 5000);
        engine.review_checked("r1", true, 5000);
        engine.tick(5120, true);
        assert!(engine.open().is_none());
    }

    #[test]
    fn without_gotify_nothing_waits_to_be_sent_later() {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request(1), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, false);
        engine.tick(1001, true);
        assert!(engine.start_send(1001).is_none());
    }

    #[test]
    fn turning_analysis_off_lets_the_incident_run_out() {
        let mut engine = Engine::default();
        engine.review(event("r1", "yard", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.drop_reviews(1030);
        engine.tick(1149, true);
        assert!(engine.open().is_some());
        engine.tick(1150, true);
        assert!(engine.open().is_none());
    }

    #[test]
    fn names_from_outside_cannot_write_markdown() {
        assert_eq!(plain("a](http://x) *b*"), "a\\]\\(http:\\/\\/x\\) \\*b\\*");
    }

    fn answered(threat: Option<Threat>, at: u64) -> Assessed {
        Assessed {
            result: Assessment {
                threat,
                seen: "A *person*.".into(),
                ..Assessment::failed(at, "They wait.".into(), "AI".into())
            },
            evidence: String::new(),
            stills: Vec::new(),
        }
    }

    /// Assesses the open incident as `threat` and gives back what was sent.
    fn assess(engine: &mut Engine, threat: Option<Threat>, now: u64) -> Vec<Outgoing> {
        let id = engine.assessment_due(now).expect("due").id.clone();
        let stills = choose(engine.open().unwrap());
        engine.assessment_begun(&id, now);
        assert!(engine.assessment_due(now + 600).is_none(), "one at a time");
        let new = Assessed {
            stills,
            ..answered(threat, now)
        };
        engine.assessed(&id, new, now);
        deliver(engine, now)
    }

    /// An incident on one camera whose first alert is out.
    fn alerted(now: u64) -> Engine {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), now, || "a".into());
        assert!(engine.assessment_due(now).is_none(), "the alert goes first");
        take_shots(&mut engine, now);
        engine.tick(now, true);
        deliver(&mut engine, now);
        engine
    }

    #[test]
    fn an_incident_is_assessed_at_once_then_at_most_once_a_minute() {
        let mut engine = alerted(1000);
        assess(&mut engine, Some(Threat::Low), 1000);
        engine.review(event("r2", "yard", Stage::New), 1010, || "b".into());
        assert_eq!(take_shots(&mut engine, 1011).len(), 1);
        assert!(engine.assessment_due(1059).is_none());
        assess(&mut engine, Some(Threat::Low), 1060);
        assert!(engine.assessment_due(1200).is_none(), "nothing new to see");
        engine.tick(1200, true);
        assert!(engine.assessment_due(1200).is_none(), "a still is coming");
        take_shots(&mut engine, 1201);
        assert!(engine.assessment_due(1201).is_some());
    }

    #[test]
    fn a_request_is_asked_about_once_unless_something_is_new() {
        // More cameras than pictures in a question: late recordings of them
        // would change nothing in it.
        for count in [2, 6] {
            let cameras: Vec<String> = (0..count).map(|n| format!("camera_{n}")).collect();
            let mut engine = Engine::default();
            engine.request(&cameras, &request(5), 1000, || "a".into());
            for _ in 0..count {
                take_shot(&mut engine, 1000);
            }
            engine.tick(1000, true);
            assert_eq!(deliver(&mut engine, 1000).len(), 1);
            assert!(engine.assessment_due(1000).is_none(), "recordings to come");
            if count == 2 {
                take_shots(&mut engine, 1001);
                assess(&mut engine, Some(Threat::Low), 1001);
            } else {
                assess(&mut engine, Some(Threat::Low), 1003);
                take_shots(&mut engine, 1004);
            }
            assert!(engine.assessment_due(1070).is_none(), "nothing new");
            engine.review(event("r1", &cameras[0], Stage::New), 1071, || "b".into());
            assess(&mut engine, Some(Threat::Low), 1071);
            engine.review(event("r1", &cameras[0], Stage::Update), 1072, || "b".into());
            assert!(engine.assessment_due(1140).is_none(), "the same event");
        }
    }

    #[test]
    fn a_failure_is_tried_again_each_minute_while_the_incident_is_open() {
        let mut engine = alerted(1000);
        engine.review(event("r1", "front_door", Stage::End), 1001, || "b".into());
        assess(&mut engine, None, 1001);
        assert!(engine.assessment_due(1060).is_none());
        let sent = assess(&mut engine, Some(Threat::High), 1061);
        assert_eq!(sent[0].priority, LOUD);
        assert!(engine.assessment_due(1120).is_none(), "answered");
        engine.tick(1121, true);
        assert!(engine.open().is_none());
    }

    #[test]
    fn a_changed_threat_is_sent_and_sounds_when_it_becomes_high() {
        let mut engine = alerted(1000);
        let mut at = 1000;
        let mut next = |threat| {
            let sent = assess(&mut engine, threat, at);
            at += 60;
            engine.tick(at, true);
            take_shots(&mut engine, at);
            sent.into_iter()
                .map(|message| (message.title, message.priority, message.body))
                .collect::<Vec<_>>()
        };
        let low = next(Some(Threat::Low));
        assert_eq!(low[0].0, "Low threat: Alert at Front door");
        assert_eq!(low[0].1, SILENT);
        assert!(low[0].2.contains("A \\*person\\*.") && low[0].2.contains("They wait."));
        assert!(next(Some(Threat::Low)).is_empty(), "unchanged");
        assert_eq!(next(Some(Threat::High))[0].1, LOUD);
        // A failure is never passed off as safe, and high is not news after it.
        let failed = next(None);
        assert_eq!(failed[0].0, "Not assessed: Alert at Front door");
        assert_eq!(failed[0].1, SILENT);
        assert!(next(None).is_empty());
        assert_eq!(next(Some(Threat::High))[0].1, SILENT);
        assert_eq!(
            next(Some(Threat::None))[0].0,
            "No threat: Alert at Front door"
        );
        assert_eq!(next(Some(Threat::High))[0].1, LOUD);
        assert_eq!(engine.open().unwrap().assessments.len(), 7);
    }

    #[test]
    fn a_picture_that_misses_a_high_threat_follows_in_an_update() {
        let mut engine = alerted(1000);
        engine.assessment_begun("a", 1000);
        engine.review(event("r2", "garage", Stage::New), 1009, || "b".into());
        engine.assessed("a", answered(Some(Threat::High), 1010), 1010);
        engine.tick(1010, true);
        let high = deliver(&mut engine, 1010);
        assert_eq!(high.len(), 1);
        assert_eq!(high[0].priority, LOUD);
        assert!(high[0].body.contains("Garage"));
        assert_eq!(high[0].pictures, ["front_door-1000"]);
        take_shots(&mut engine, 1011);
        engine.tick(1069, true);
        assert!(deliver(&mut engine, 1069).is_empty());
        engine.tick(1070, true);
        let update = deliver(&mut engine, 1070);
        assert_eq!(update[0].pictures, ["garage-1011"]);
        assert_eq!(update[0].priority, SILENT);
        assert!(update[0].body.contains("More pictures: Garage."));
    }

    #[test]
    fn an_incident_waits_for_its_answer_and_ends_with_it() {
        let mut engine = alerted(1000);
        engine.review(event("r1", "front_door", Stage::End), 1001, || "b".into());
        engine.assessment_begun("a", 1100);
        engine.tick(1130, true);
        assert!(engine.open().is_some());
        engine.assessed("a", answered(Some(Threat::High), 1140), 1140);
        assert_eq!(engine.assessment().unwrap().threat, Some(Threat::High));
        engine.tick(1140, true);
        assert!(engine.open().is_none());
        let sent = deliver(&mut engine, 1140);
        assert_eq!(sent[0].priority, LOUD);
        assert!(sent[1].body.contains("Last assessment: High threat."));

        // A restart keeps the answer; a new incident starts without one.
        let text = serde_json::to_string(&engine.take_changed()).unwrap();
        let mut engine = Engine::resume(serde_json::from_str(&text).unwrap(), 1150);
        assert!(engine.assessment().is_some());
        engine.review(event("r9", "yard", Stage::New), 1160, || "c".into());
        assert!(engine.assessment().is_none());
    }

    #[test]
    fn an_incident_without_pictures_is_not_assessed_once() {
        let mut engine = Engine::default();
        engine.review(event("r1", "yard", Stage::New), 1000, || "a".into());
        while let Some((id, shot)) = engine.next_shot() {
            engine.shot_failed(&id, &shot, true);
        }
        engine.tick(1000, true);
        deliver(&mut engine, 1000);
        assert_eq!(assess(&mut engine, None, 1000).len(), 1);
        assert!(engine.assessment_due(1100).is_none());
    }

    const BRIEF: Brief = Brief {
        cameras: 3,
        ai: true,
        report: true,
    };

    /// A brief engine whose first alert is out, at 1000.
    fn brief_alert() -> Engine {
        let mut engine = Engine {
            brief: Some(BRIEF),
            ..Engine::default()
        };
        let new = event("r1", "front_gate", Stage::New);
        engine.notice(&new, 1000);
        engine.review(new, 1000, || "1000-ab".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, true);
        let first = deliver(&mut engine, 1000);
        assert_eq!(first[0].title, "Person at the front gate");
        assert!(first[0].brief && first[0].body.contains("Nobody else"));
        assert_eq!((first[0].priority, first[0].pictures.len()), (LOUD, 1));
        engine
    }

    /// Lets a brief incident end at 1300, giving back its id.
    fn end_briefly(engine: &mut Engine) {
        engine.review(event("r1", "front_gate", Stage::End), 1180, || "b".into());
        take_shots(engine, 1180);
        engine.tick(1300, true);
        assert!(engine.open().is_none());
        assert!(engine.take_ended()[0].ended_briefly());
    }

    fn report() -> Report {
        Report {
            id: "1000-ab".into(),
            ..crate::security::report::tests::finished()
        }
    }

    #[test]
    fn a_brief_incident_sends_one_picture_and_joins_its_report() {
        let mut engine = brief_alert();
        let high = assess(&mut engine, Some(Threat::High), 1001);
        assert!(high[0].title.starts_with("High threat: "));
        assert_eq!((high[0].priority, high[0].pictures.len()), (LOUD, 1));
        engine.review(event("r2", "driveway", Stage::New), 1120, || "b".into());
        engine.review(event("r2", "driveway", Stage::End), 1121, || "b".into());
        take_shots(&mut engine, 1121);
        engine.tick(1121, true);
        let joined = deliver(&mut engine, 1121);
        assert!(joined[0].title.starts_with("Also on Driveway: "));
        assert_eq!(joined[0].pictures, ["driveway-1121"]);

        end_briefly(&mut engine);
        assert_eq!(engine.awaits_report(), Some("1000-ab"));
        assert!(engine.start_send(1300).is_none(), "waits for the report");
        engine.report_ready(&report());
        assert!(engine.awaits_report().is_none());
        let end = deliver(&mut engine, 1310);
        assert_eq!(end.len(), 1);
        assert!(end[0].title.starts_with("Ended: "));
        assert!(
            end[0]
                .body
                .contains("Someone forced <the> gate. It is dark.")
        );
        assert_eq!(end[0].pictures.len(), 1);
    }

    #[test]
    fn a_brief_end_goes_alone_after_two_minutes_even_after_a_restart() {
        let mut engine = brief_alert();
        end_briefly(&mut engine);
        let text = serde_json::to_string(&engine.take_changed()).unwrap();
        let mut engine = Engine::resume(serde_json::from_str(&text).unwrap(), 1310);
        assert_eq!(engine.awaits_report(), Some("1000-ab"));
        assert!(engine.start_send(1419).is_none());
        let end = deliver(&mut engine, 1420);
        assert_eq!(end.len(), 1);
        assert!(end[0].body.ends_with("The report will be in Ruru."));
        engine.report_ready(&report());
        assert!(engine.start_send(1430).is_none(), "nothing follows");

        // With reports kept from Gotify there is nothing to wait for.
        let mut engine = brief_alert();
        engine.brief = Some(Brief {
            report: false,
            ..BRIEF
        });
        end_briefly(&mut engine);
        assert_eq!(deliver(&mut engine, 1300).len(), 1);
    }

    #[test]
    fn something_on_another_camera_is_not_passed_off_as_nothing() {
        let mut engine = Engine {
            brief: Some(BRIEF),
            ..Engine::default()
        };
        engine.notice(&event("r9", "yard", Stage::New), 990);
        engine.review(event("r1", "front_gate", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, true);
        assert!(!deliver(&mut engine, 1000)[0].body.contains("Nobody else"));
    }
}
