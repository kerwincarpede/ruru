use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};

pub use super::Verdict;
use super::brief::{self, Brief, Words};
use super::frigate::{ReviewEvent, Severity, Stage, Track};
pub use super::post::Delivery;
use super::post::Post;
use super::report::Report;
use super::wire::Request;
use super::{
    AlarmSensor, Assessment, StartedKind, Threat,
    checks::RECENT,
    home::{Change, Home, remember},
    spoken::{self, Announcement, Spoken},
};
use crate::mqtt::discovery::camera_label;

pub const ALARM: &str = "The alarm went off";
const MAX_ALARMS: usize = 32;
pub const QUIET: u64 = 120;
const UPDATE_GAP: u64 = 60;
const SAME_REASON: u64 = 10 * 60;
const NAMED: usize = 3;
const LOOK_GAP: u64 = 60;
const PICTURE_WAIT: u64 = 3;
pub const STILLS_A_LOOK: u64 = 4;
const LEAD_UP_GAP: u64 = 5;
const LEAD_UP_WAIT: u64 = 30;
const MAX_STILLS: usize = 400;
const MAX_CAMERAS: usize = crate::settings::MAX_TILES;
const LIVE_TRIES: u8 = 3;
const REPORT_WAIT: u64 = 120;
const REVIEW_LIFE: u64 = 60 * 60;
const MESSAGE_LIFE: u64 = 24 * 60 * 60;
const LONGEST_WAIT: u64 = 60;
const MAX_PICTURES: usize = 4;
const LOUD: u8 = 8;
const SILENT: u8 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shot {
    pub camera: String,
    pub at: Option<u64>,
    tries: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closeup: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lead_up: Option<LeadUp>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct LeadUp {
    next: u64,
    until: u64,
}

impl Shot {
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
            closeup: None,
            lead_up: None,
        }
    }

    fn lead_up(camera: &str, at: u64, now: u64) -> Self {
        Self {
            lead_up: Some(LeadUp {
                next: now,
                until: now + LEAD_UP_WAIT,
            }),
            ..Self::recorded(camera, at)
        }
    }

    fn is_retried(&self) -> bool {
        self.lead_up
            .is_some_and(|lead_up| lead_up.next + LEAD_UP_WAIT > lead_up.until)
    }

    fn is_recorded(&self) -> bool {
        self.at.is_some() && self.lead_up.is_none() && self.closeup.is_none()
    }

    fn is_ready(&self, now: u64) -> bool {
        self.lead_up.is_none_or(|lead_up| now >= lead_up.next)
    }

    pub fn closeup(track: &Track) -> Self {
        Self {
            closeup: Some(track.id.clone()),
            ..Self::recorded(&track.camera, track.best)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Still {
    pub token: String,
    pub camera: String,
    pub shows: u64,
    pub saved: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub close: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    First,
    Update,
    Assessment,
    End,
    Alarm,
    Notice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Outgoing {
    pub kind: Kind,
    pub title: String,
    pub body: String,
    pub pictures: Vec<String>,
    pub priority: u8,
    pub delivery: Delivery,
    #[serde(default)]
    to: Option<Post>,
    #[serde(default)]
    pub brief: bool,
    #[serde(default)]
    held_until: Option<u64>,
    created: u64,
    settled: Option<u64>,
}

impl Outgoing {
    fn settle(&mut self, delivery: Delivery, now: u64) {
        self.delivery = delivery;
        self.settled = Some(now);
    }

    pub fn is_urgent(&self) -> bool {
        self.kind == Kind::Alarm || (self.kind == Kind::Notice && self.priority == LOUD)
    }

    fn unsettled(&self) -> bool {
        matches!(self.delivery, Delivery::Waiting | Delivery::Sending)
    }

    fn sum_up(&mut self, now: u64) {
        let Some(to) = &self.to else { return };
        self.delivery = to.outcome();
        if self.settled.is_none() && (to.reached_someone() || !self.unsettled()) {
            self.settled = Some(now);
        }
    }

    fn address(&mut self, people: &[String], now: u64) -> bool {
        if !self.unsettled() {
            return false;
        }
        let old = now >= self.created + MESSAGE_LIFE;
        let new = self.to.is_none();
        let to = self.to.get_or_insert_with(|| Post::to(people));
        let dropped = to.keep(if old { &[] } else { people });
        if new || dropped {
            self.sum_up(now);
        }
        new || dropped
    }

    fn waits_for(&self, person: &str) -> bool {
        self.unsettled() && self.to.as_ref().is_none_or(|to| to.waits_for(person))
    }

    fn is_held(&self) -> bool {
        self.held_until.is_some() && self.unsettled() && !self.to.as_ref().is_some_and(Post::is_out)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Review {
    pub camera: String,
    pub seen: u64,
    pub ended: bool,
    #[serde(default)]
    pub started: u64,
    #[serde(default)]
    pub objects: Vec<String>,
    #[serde(default)]
    pub alert: bool,
    #[serde(default)]
    pub heard: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    became_alert: Option<u64>,
    #[serde(default)]
    pub detections: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    let_go: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct About {
    pub cameras: Vec<String>,
    pub requests: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assessed {
    pub result: Assessment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<About>,
    #[serde(default)]
    pub evidence: String,
    #[serde(default)]
    pub stills: Vec<Still>,
}

fn highest(answers: Vec<&Assessed>) -> Option<&Assessed> {
    answers.into_iter().max_by_key(|assessed| {
        let threat = assessed.result.threat;
        (threat > Some(Threat::None), threat.is_none(), threat)
    })
}

impl Assessed {
    pub fn place<'a>(&'a self, incident: &'a Incident) -> &'a [String] {
        match (&self.result.camera, &self.about) {
            (Some(camera), _) => std::slice::from_ref(camera),
            (None, Some(about)) => &about.cameras,
            (None, None) => &incident.cameras,
        }
    }

    fn is_assessed(&self) -> bool {
        self.result.threat.is_some()
    }

    fn asked_about(&self) -> Vec<&str> {
        match &self.about {
            Some(about) => about.cameras.iter().map(String::as_str).collect(),
            None => self.stills.iter().map(|s| s.camera.as_str()).collect(),
        }
    }

    fn shown_on(&self) -> Vec<&str> {
        let named = self.result.camera.as_deref();
        named.map_or_else(|| self.asked_about(), |camera| vec![camera])
    }

    fn replaces(&self, earlier: &Self) -> bool {
        let cameras = self.asked_about();
        cameras.is_empty() || earlier.shown_on().iter().all(|c| cameras.contains(c))
    }

    fn repeats(&self, earlier: &Self) -> bool {
        earlier.result.why == self.result.why && earlier.asked_about() == self.asked_about()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response {
    pub response: Verdict,
    pub at: u64,
    #[serde(default)]
    pub by: Option<String>,
}

impl Response {
    pub fn keep(self, given: &mut Vec<Self>) {
        let place = given.partition_point(|other| other.at <= self.at);
        given.insert(place, self);
    }
}

#[derive(Debug, Default)]
pub struct Unasked {
    pub lead_up: Vec<Still>,
    pub last_minutes: Vec<Still>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asked {
    pub at: u64,
    pub minutes: u8,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub near: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lead_up: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cameras: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    own_message: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    answered: bool,
}

impl Asked {
    fn looks_back(&self) -> impl Iterator<Item = u64> {
        let window = u64::from(self.minutes) * 60;
        let most = if window <= RECENT + 60 {
            RECENT - 60
        } else {
            window
        };
        let back = if window == 0 { 0 } else { STILLS_A_LOOK - 1 };
        let at = self.at;
        (1..=back).map(move |step| {
            let ago = window * step / (STILLS_A_LOOK - 1);
            at.saturating_sub(ago.min(most))
        })
    }

    pub fn what(&self) -> String {
        if self.minutes == 0 {
            self.reason.clone()
        } else {
            format!("Request: {}", self.reason)
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Alarm {
    pub at: u64,
    pub mode: Option<String>,
    pub sensors: Vec<AlarmSensor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Incident {
    pub id: String,
    pub started: u64,
    pub ended: Option<u64>,
    last_activity: u64,
    last_look: u64,
    pub reasons: Vec<String>,
    #[serde(default)]
    pub requests: Vec<Asked>,
    #[serde(default)]
    untold: Vec<Asked>,
    #[serde(default)]
    pub alarms: Vec<Alarm>,
    #[serde(default)]
    pub opened_by: Option<StartedKind>,
    pub cameras: Vec<String>,
    #[serde(default)]
    pub(super) joined: BTreeMap<String, u64>,
    announced: usize,
    severity: Option<Severity>,
    pub objects: BTreeSet<String>,
    pub(super) reviews: BTreeMap<String, Review>,
    shots: Vec<Shot>,
    pub stills: Vec<Still>,
    pub messages: Vec<Outgoing>,
    #[serde(default)]
    pub responses: Vec<Response>,
    #[serde(default)]
    pub assessments: Vec<Assessed>,
    #[serde(default)]
    pub confirmed: bool,
    #[serde(default)]
    told: Option<Threat>,
    #[serde(default)]
    pub(super) spoken: Option<Spoken>,
    #[serde(default)]
    pub activity: Vec<Change>,
    #[serde(default)]
    pub missed: bool,
    #[serde(skip)]
    checking: bool,
}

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

pub fn nearest_first<'a>(
    cameras: &'a [String],
    near: &'a [String],
) -> impl Iterator<Item = &'a String> {
    let rest = cameras.iter().filter(|camera| !near.contains(camera));
    near.iter().chain(rest)
}

impl Review {
    pub fn moment(&self) -> u64 {
        self.became_alert.unwrap_or(self.started)
    }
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
            untold: Vec::new(),
            alarms: Vec::new(),
            opened_by: None,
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
            confirmed: false,
            told: None,
            spoken: None,
            activity: Vec::new(),
            missed: false,
            checking: false,
        }
    }

    pub fn is_open(&self) -> bool {
        self.ended.is_none()
    }

    fn over(&self) -> impl Iterator<Item = String> {
        let over = |review: &Review| review.ended && !review.let_go;
        self.reviews
            .iter()
            .filter(move |(_, review)| over(review))
            .map(|(id, _)| id.clone())
    }

    fn unsettled(&self) -> bool {
        self.messages.iter().any(Outgoing::unsettled)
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

    fn awaits_picture(&self, camera: &str) -> bool {
        self.shots
            .iter()
            .any(|shot| shot.at.is_none() && shot.camera == camera)
            && !self.stills.iter().any(|still| still.camera == camera)
    }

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
            priority: if matches!(kind, Kind::First | Kind::Alarm) {
                LOUD
            } else {
                SILENT
            },
            delivery: Delivery::Waiting,
            brief: false,
            held_until: None,
            created: now,
            settled: None,
            to: None,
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

    pub fn subject(&self) -> String {
        let main = self.main_answer().into_iter();
        main.chain(self.assessments.iter().rev())
            .map(|assessed| &assessed.result.title)
            .find(|title| !title.is_empty())
            .map_or_else(|| self.causes(), |title| brief::outside(title))
    }

    fn causes(&self) -> String {
        let mut reasons: Vec<String> = Vec::new();
        for reason in &self.reasons {
            if !reasons.contains(reason) {
                reasons.push(reason.clone());
            }
        }
        if reasons.len() < 2 {
            return brief::facts(self);
        }
        if reasons.len() > NAMED {
            let more = reasons.split_off(NAMED).len();
            reasons.push(format!("{more} more"));
        }
        brief::outside(&brief::list(&reasons))
    }

    fn is_repeated(&self, reason: &str, cameras: &[String], now: u64) -> bool {
        self.requests.iter().any(|asked| {
            asked.own_message
                && asked.reason == reason
                && now < asked.at + SAME_REASON
                && cameras.iter().all(|camera| asked.cameras.contains(camera))
        })
    }

    fn requests_on(&self, cameras: &[&str], at: u64) -> Vec<usize> {
        let covers = |asked: &Asked| {
            let unknown = asked.cameras.is_empty() || cameras.is_empty();
            unknown || asked.cameras.iter().any(|c| cameras.contains(&c.as_str()))
        };
        let requests = self.requests.iter().enumerate();
        requests
            .filter(|(_, asked)| asked.at <= at && covers(asked))
            .map(|(index, _)| index)
            .collect()
    }

    fn requests_answered(&self, new: &Assessed) -> Vec<usize> {
        let cameras: Vec<&str> = match &new.result.camera {
            Some(camera) => vec![camera],
            None => new.stills.iter().map(|s| s.camera.as_str()).collect(),
        };
        let newest = new.stills.iter().map(|still| still.shows).max();
        self.requests_on(&cameras, newest.unwrap_or(new.result.at))
    }

    fn headline_of(&self, requests: &[usize]) -> String {
        let last = requests.last();
        last.map_or_else(|| self.headline(), |at| self.requests[*at].reason.clone())
    }

    pub fn is_told(&self) -> bool {
        self.messages
            .iter()
            .any(|message| message.kind != Kind::Notice)
    }

    pub fn last_shown(&self, camera: &str) -> Option<u64> {
        let stills = self.assessments.iter().flat_map(|done| &done.stills);
        let shown = stills.filter(|still| still.camera == camera);
        shown.map(|still| still.shows).max()
    }

    pub fn is_asked(&self, still: &Still) -> bool {
        let mut stills = self.assessments.iter().flat_map(|done| &done.stills);
        stills.any(|asked| asked.token == still.token)
    }

    pub fn pictures_are_in(&self, now: u64) -> bool {
        let looked = self.joined.values().copied().fold(self.last_look, u64::max);
        let looked = self.requests.iter().fold(looked, |looked, asked| {
            if asked.at > looked + PICTURE_WAIT {
                asked.at
            } else {
                looked
            }
        });
        self.shots.iter().all(Shot::is_retried) || now >= looked + PICTURE_WAIT
    }

    pub fn near(&self) -> &[String] {
        self.requests.last().map_or(&[], |asked| &asked.near)
    }

    fn look_before(&mut self, camera: &str, started: u64, before: u64, now: u64) {
        let at = started.saturating_sub(before);
        let same = |shot: &Shot| shot.lead_up.is_some() && shot.camera == camera;
        if before > 0
            && self.cameras.iter().any(|name| name == camera)
            && self.stills.len() < MAX_STILLS
            && !self.shots.iter().any(|s| same(s) && s.at == Some(at))
        {
            self.shots.push(Shot::lead_up(camera, at, now));
        }
    }

    pub fn is_from_before_a_request(&self, still: &Still) -> bool {
        self.requests.iter().any(|asked| {
            asked.cameras.contains(&still.camera) && asked.looks_back().any(|at| at == still.shows)
        })
    }

    pub fn unasked_pictures(&self, cameras: &[String], near: bool, until: u64) -> Unasked {
        let awaited = |shot: &Shot| {
            cameras.contains(&shot.camera) && (shot.is_recorded() || near && shot.lead_up.is_some())
        };
        if self.shots.iter().any(awaited) {
            return Unasked::default();
        }
        let requests = self.requests.iter().filter(|asked| asked.at <= until);
        let requests: Vec<&Asked> = requests.collect();
        let mut unasked = Unasked::default();
        for still in &self.stills {
            if !cameras.contains(&still.camera) || self.is_asked(still) {
                continue;
            }
            let back = |asked: &&Asked| asked.looks_back().any(|at| at == still.shows);
            if near && requests.iter().any(|a| a.lead_up == Some(still.shows)) {
                unasked.lead_up.push(still.clone());
            } else if requests.iter().any(back) {
                unasked.last_minutes.push(still.clone());
            }
        }
        unasked
    }

    pub fn remember(&mut self, changes: Vec<Change>) -> bool {
        remember(&mut self.activity, changes)
    }

    fn newest_answers(&self, wanted: impl Fn(&Assessed) -> bool) -> Vec<&Assessed> {
        let mut newest: Vec<&Assessed> = Vec::new();
        for new in self.assessments.iter().filter(|new| wanted(new)) {
            newest.retain(|earlier| !new.replaces(earlier));
            newest.push(new);
        }
        newest
    }

    pub fn standing_answer(&self) -> Option<&Assessed> {
        highest(self.newest_answers(|_| true))
    }

    pub fn main_answer(&self) -> Option<&Assessed> {
        let confirmed = self.assessments.iter().filter(|a| a.result.confirmed());
        let confirmed = confirmed.max_by_key(|assessed| assessed.result.threat);
        confirmed
            .filter(|_| !self.is_open())
            .or_else(|| highest(self.newest_answers(Assessed::is_assessed)))
    }

    pub fn known_threat(&self) -> Option<Threat> {
        self.main_answer()?.result.threat
    }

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
        let cameras = [joined, late].concat();
        let pictures = self.pictures(&cameras);
        let names: Vec<&str> = cameras.iter().map(String::as_str).collect();
        let title = self.headline_of(&self.requests_on(&names, now));
        self.write(Kind::Update, title, body, pictures, now);
    }

    fn write_request(&mut self, asked: &Asked, brief: Option<Brief>, now: u64) {
        let announced = self.announced;
        if let Some(brief) = brief {
            let words = brief::requested(self, asked, brief.ai);
            self.write_brief(Kind::First, words, now);
        } else {
            let body = format!("{}Cameras: {}.", self.seen(), plain(&names(&asked.cameras)));
            let near_first: Vec<String> = nearest_first(&asked.cameras, &asked.near)
                .cloned()
                .collect();
            let pictures = self.pictures(&near_first);
            self.write(Kind::First, asked.reason.clone(), body, pictures, now);
        }
        let joined = &self.cameras[announced..];
        if joined.iter().any(|camera| !asked.cameras.contains(camera)) {
            self.announced = announced;
        }
    }

    fn write_requests(&mut self, now: u64, brief: Option<Brief>) -> bool {
        let mut changed = false;
        while let Some(asked) = self.untold.first() {
            let waiting = asked.cameras.iter().any(|camera| {
                let new = |still: &Still| still.camera == *camera && still.shows >= asked.at;
                let coming = |shot: &Shot| shot.at.is_none() && shot.camera == *camera;
                self.shots.iter().any(coming) && !self.stills.iter().any(new)
            });
            if waiting && now < asked.at + PICTURE_WAIT {
                break;
            }
            let asked = self.untold.remove(0);
            self.write_request(&asked, brief, now);
            changed = true;
        }
        changed
    }

    fn write_end(&mut self, now: u64) {
        let minutes = (now.saturating_sub(self.started) / 60).max(1);
        let body = format!(
            "{}{}Lasted {minutes} {}. Cameras: {}.",
            self.seen(),
            self.most_serious(),
            if minutes == 1 { "minute" } else { "minutes" },
            plain(&names(&self.cameras))
        );
        let pictures = self.pictures(&self.cameras);
        let what = if self.reasons.is_empty() {
            self.headline()
        } else {
            self.causes()
        };
        let title = format!("Ended: {what}");
        self.write(Kind::End, title, body, pictures, now);
    }

    fn most_serious(&self) -> String {
        self.main_answer()
            .map(|main| {
                format!(
                    "Most serious assessment: {}. {}\n\n",
                    main.result.level(),
                    plain(&main.result.why)
                )
            })
            .unwrap_or_default()
    }

    fn assessed(&mut self, new: Assessed, now: u64, brief: bool) {
        if new.result.threat.is_none() {
            let failures = self.assessments.iter().rposition(Assessed::is_assessed);
            let failures = failures.map_or(0, |last| last + 1);
            let repeated = |failed: &Assessed| new.repeats(failed);
            if let Some(index) = self.assessments[failures..].iter().position(repeated) {
                self.assessments.remove(failures + index);
            }
        }
        self.assessments.push(new.clone());
        let confirmed = new.result.confirmed();
        let newly = confirmed && !self.confirmed;
        self.confirmed |= confirmed;
        let requests = self.requests_answered(&new);
        let waiting = |index: &usize| {
            let asked = &self.requests[*index];
            asked.own_message && !asked.answered
        };
        let answered: Vec<usize> = requests.iter().copied().filter(waiting).collect();
        let answers = !answered.is_empty();
        let asked = !self.requests.is_empty();
        let counts = |done: &Assessed| asked || done.result.confirmed();
        let mut newest = self.newest_answers(Assessed::is_assessed);
        newest.retain(|done| counts(done));
        if new.is_assessed()
            && counts(&new)
            && let Some(highest) = highest(newest).cloned()
            && (newly || self.told != highest.result.threat || answers)
        {
            let new = if newly || answers {
                new
            } else {
                highest.clone()
            };
            let threat = new.result.threat;
            let loud = threat >= Some(Threat::Medium) && (newly || self.told < threat || answers);
            if new == highest {
                self.told = threat;
            }
            for index in &requests {
                self.requests[*index].answered = true;
            }
            let headline = if answers {
                self.headline_of(&answered)
            } else {
                self.headline_of(&self.requests_answered(&new))
            };
            if brief {
                let words = brief::assessed(self, &new, answers.then_some(headline.as_str()));
                self.write_brief(Kind::Assessment, words, now);
            } else {
                self.write_assessment(&new.result, &headline, now);
            }
            if loud && let Some(message) = self.messages.last_mut() {
                message.priority = LOUD;
            }
        }
    }

    fn write_assessment(&mut self, result: &Assessment, headline: &str, now: u64) {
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
        let title = format!("{}: {headline}", result.level());
        let mut first = self.cameras[self.announced..].to_vec();
        first.extend(self.late_pictures());
        let rest = self.cameras.iter().filter(|name| !first.contains(name));
        let order: Vec<String> = first.iter().chain(rest).cloned().collect();
        let pictures = self.pictures(&order);
        self.write(Kind::Assessment, title, body, pictures, now);
    }

    fn drop_old_alarms(&mut self) {
        if self.alarms.len() >= MAX_ALARMS {
            self.alarms.drain(1..=self.alarms.len() - MAX_ALARMS + 1);
        }
        let sending = |message: &Outgoing| message.to.as_ref().is_some_and(Post::is_sending);
        if self.messages.iter().any(sending) {
            return;
        }
        let old = |message: &Outgoing| message.kind == Kind::Alarm && !message.unsettled();
        let settled = self.messages.iter().filter(|message| old(message)).count();
        let mut over = settled.saturating_sub(MAX_ALARMS);
        self.messages.retain(|message| {
            let drop = over > 0 && old(message);
            over -= usize::from(drop);
            !drop
        });
    }

    fn write_alarm(&mut self, alarm: &Alarm, brief: Option<Brief>, ai: bool) {
        let now = alarm.at;
        let pictures = self.pictures(&self.cameras);
        if brief.is_some() {
            let picture = self.stills.iter().max_by_key(|still| still.shows);
            let words = brief::alarm(alarm, ai, picture);
            self.write_brief(Kind::Alarm, words, now);
            return;
        }
        let (title, lead) = brief::went_off(alarm);
        let next = if ai {
            "Ruru is checking the cameras."
        } else {
            "Look at the cameras."
        };
        let body = format!(
            "{lead} {next}\n\n{}{}",
            self.seen(),
            if self.cameras.is_empty() {
                String::new()
            } else {
                format!("Cameras: {}.", plain(&names(&self.cameras)))
            }
        );
        self.write(Kind::Alarm, title, body, pictures, now);
    }

    fn tick(&mut self, now: u64, brief: Option<Brief>, alone: bool, ai: bool) -> bool {
        if !self.is_open() {
            return false;
        }
        let mut changed = false;
        let waits = ai && self.requests.is_empty();
        if !waits && !self.is_told() {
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
            if !self.untold.is_empty() {
                self.untold.remove(0);
            }
            changed = true;
        }
        changed |= self.write_requests(now, brief);
        let last = self.messages.last().and_then(|message| message.settled);
        if let Some(last) = last
            && self.is_told()
            && now >= last + UPDATE_GAP
        {
            let joined = &self.cameras[self.announced..];
            let waiting = joined.iter().any(|name| {
                let since = self.joined.get(name).copied().unwrap_or_default();
                self.awaits_picture(name) && now < since + PICTURE_WAIT
            });
            let late = if brief.is_some() {
                Vec::new()
            } else {
                self.late_pictures()
            };
            if !waiting && (!joined.is_empty() || !late.is_empty()) {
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
            && !self.checking
            && self.reviews.values().all(|review| review.ended)
            && now >= self.last_activity + QUIET
        {
            self.ended = Some(now);
            match brief {
                _ if !self.is_told() => {}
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

#[derive(Debug, Default)]
pub struct Engine {
    incidents: Vec<Incident>,
    finished: HashSet<String>,
    changed: BTreeSet<String>,
    latest: Option<(String, bool)>,
    assessment: Option<Assessment>,
    ended: Vec<String>,
    pub announcements: Vec<Announcement>,
    pub brief: Option<Brief>,
    pub holding: bool,
    pub ai: bool,
    pub before: u64,
    pub since: u64,
    going_on: BTreeMap<String, (String, u64)>,
}

impl Engine {
    pub fn resume(saved: Vec<Incident>, now: u64) -> Self {
        let mut engine = Self::default();
        let mut saved = saved;
        saved.sort_by_key(|incident| incident.started);
        for mut incident in saved {
            for message in &mut incident.messages {
                if message.delivery == Delivery::Sending {
                    message.settle(Delivery::Sent, now);
                    engine.changed.insert(incident.id.clone());
                } else if message.to.as_mut().is_some_and(Post::resume) {
                    message.sum_up(now);
                    engine.changed.insert(incident.id.clone());
                }
            }
            engine.finished.extend(incident.over());
            engine.latest = Some((incident.id.clone(), incident.is_open()));
            engine.assessment = incident.standing_answer().map(|a| a.result.clone());
            if incident.is_open() || incident.unsettled() {
                engine.incidents.push(incident);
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

    pub fn latest(&self) -> Option<(&str, bool)> {
        self.latest.as_ref().map(|(id, open)| (id.as_str(), *open))
    }

    pub fn assessment(&self) -> Option<&Assessment> {
        self.assessment.as_ref()
    }

    pub fn hold_open(&mut self, checking: bool) {
        for incident in &mut self.incidents {
            incident.checking = checking && incident.is_open();
        }
    }

    pub fn add_stills(&mut self, id: &str, stills: &[Still]) {
        if let Some(incident) = self.get_mut(id) {
            for still in stills {
                let new = !still.close && !incident.stills.iter().any(|s| s.token == still.token);
                if new && incident.stills.len() < MAX_STILLS {
                    incident.shots.retain(|shot| {
                        shot.lead_up.is_none()
                            || shot.camera != still.camera
                            || shot.at != Some(still.shows)
                    });
                    incident.stills.push(still.clone());
                }
            }
        }
    }

    pub fn note_activity(&mut self, changes: Vec<Change>, missed: bool) {
        if let Some(incident) = self.incidents.iter_mut().find(|i| i.is_open()) {
            let newly = missed && !incident.missed;
            incident.missed |= missed;
            if incident.remember(changes) || newly {
                self.changed.insert(incident.id.clone());
            }
        }
    }

    pub fn keep_activity(&mut self, home: &Home) {
        for incident in &mut self.incidents {
            let before = incident.activity.clone();
            home.keep(&mut incident.activity);
            if incident.activity != before {
                self.changed.insert(incident.id.clone());
            }
        }
    }

    pub fn tell(&mut self, id: &str, lost: Option<&str>, now: u64) {
        let brief = self.brief.is_some();
        let Some(incident) = self.get_mut(id) else {
            return;
        };
        let announced = incident.announced;
        let (title, body) = match lost {
            None => (
                "Ruru can check the cameras again",
                "It checks them for the alarm, as before.".to_string(),
            ),
            Some(why) => (
                "Ruru cannot check the cameras",
                format!("The alarm is on, but Ruru cannot confirm what the cameras see. {why}"),
            ),
        };
        let body = if brief { body } else { plain(&body) };
        incident.write(Kind::Notice, title.into(), body, Vec::new(), now);
        incident.announced = announced;
        if let Some(message) = incident.messages.last_mut() {
            message.brief = brief;
            if lost.is_some() {
                message.priority = LOUD;
            }
        }
    }

    pub fn alarm(&mut self, cameras: &[String], alarm: Alarm, id: impl FnOnce() -> String) {
        let request = Request {
            cameras: cameras.to_vec(),
            group: None,
            near: Vec::new(),
            minutes: 0,
            reason: ALARM.into(),
        };
        self.request(cameras, &request, alarm.at, id);
        let (brief, ai) = (self.brief, self.ai);
        if let Some(incident) = self.incidents.iter_mut().find(|i| i.is_open()) {
            incident.drop_old_alarms();
            incident.write_alarm(&alarm, brief, ai);
            incident.alarms.push(alarm);
        }
    }

    pub fn assessed(&mut self, id: &str, new: Assessed, now: u64) {
        let brief = self.brief.is_some();
        let latest = self.latest().is_some_and(|(latest, _)| latest == id);
        let Some(incident) = self.get_mut(id) else {
            if latest {
                self.assessment = Some(new.result);
            }
            return;
        };
        let said = spoken::announce(incident, &new, now);
        incident.assessed(new, now, brief);
        let standing = incident.standing_answer().map(|a| a.result.clone());
        if let Some((spoken, announcement)) = said {
            incident.spoken = Some(spoken);
            self.announcements.extend(announcement);
        }
        if latest {
            self.assessment = standing;
        }
    }

    pub fn take_ended(&mut self) -> Vec<Incident> {
        let ended = std::mem::take(&mut self.ended);
        self.incidents
            .iter()
            .filter(|incident| ended.contains(&incident.id))
            .cloned()
            .collect()
    }

    pub fn holds(&self, id: &str, person: &str) -> bool {
        self.incidents.iter().any(|incident| {
            incident.id == id
                && (incident.is_open() || incident.messages.iter().any(|m| m.waits_for(person)))
        })
    }

    pub fn forget(&mut self, id: &str) {
        self.incidents.retain(|incident| incident.id != id);
    }

    pub fn take_changed(&mut self) -> Vec<Incident> {
        let changed = std::mem::take(&mut self.changed);
        let out = self
            .incidents
            .iter()
            .filter(|incident| changed.contains(&incident.id))
            .cloned()
            .collect();
        self.incidents
            .retain(|incident| incident.is_open() || incident.unsettled());
        out
    }

    fn opened(&mut self, by: StartedKind, now: u64, id: impl FnOnce() -> String) -> &mut Incident {
        let index = match self.incidents.iter().position(Incident::is_open) {
            Some(index) => index,
            None => {
                let mut incident = Incident::new(id(), now);
                incident.opened_by = Some(by);
                self.latest = Some((incident.id.clone(), true));
                self.assessment = None;
                self.incidents.push(incident);
                self.incidents.len() - 1
            }
        };
        self.changed.insert(self.incidents[index].id.clone());
        &mut self.incidents[index]
    }

    pub fn notice(&mut self, event: &ReviewEvent, now: u64) {
        self.going_on
            .retain(|_, (_, heard)| now < *heard + REVIEW_LIFE);
        if event.stage == Stage::End {
            self.going_on.remove(&event.id);
            self.finished.insert(event.id.clone());
        } else if !self.finished.contains(&event.id) {
            self.going_on
                .insert(event.id.clone(), (event.camera.clone(), now));
        }
    }

    pub fn awaits_report(&self) -> Option<&str> {
        self.incidents
            .iter()
            .find(|incident| incident.messages.iter().any(Outgoing::is_held))
            .map(|incident| incident.id.as_str())
    }

    pub fn report_ready(&mut self, report: &Report) {
        let Some(incident) = self.get_mut(&report.id) else {
            return;
        };
        let words = brief::ended_with(incident, report);
        if let Some(message) = incident.messages.iter_mut().find(|m| m.is_held()) {
            message.title = words.title;
            message.body = words.body;
            message.pictures = words.picture.into_iter().collect();
            message.held_until = None;
        }
    }

    pub fn review(&mut self, event: ReviewEvent, now: u64, id: impl FnOnce() -> String) {
        let ended = event.stage == Stage::End;
        if ended {
            self.finished.insert(event.id.clone());
            if !self.knows_review(&event.id) {
                return;
            }
        } else if self.finished.contains(&event.id) {
            return;
        }
        let (lead, since) = (self.before, self.since);
        let incident = self.opened(StartedKind::Camera, now, id);
        incident.last_activity = now;
        incident.severity = incident.severity.max(Some(event.severity));
        let before = incident
            .reviews
            .get(&event.id)
            .filter(|review| ended || !review.let_go);
        let alert = event.severity == Severity::Alert || before.is_some_and(|review| review.alert);
        let became_alert = match before {
            Some(review) if alert && !review.alert => Some(now),
            Some(review) => review.became_alert,
            None => None,
        };
        let heard = match before {
            Some(review) if became_alert != Some(now) => review.heard,
            _ => now,
        };
        let started = before
            .map(|review| review.started)
            .unwrap_or_else(|| event.started().unwrap_or(now).max(since).min(now));
        for object in event.objects.iter().cloned() {
            if incident.objects.len() < 16 {
                incident.objects.insert(object);
            }
        }
        if !incident.cameras.contains(&event.camera) {
            incident.join(&event.camera, now);
            incident.look_before(&event.camera, started, lead, now);
        } else if became_alert == Some(now) {
            incident.look(&event.camera);
        }
        incident.reviews.insert(
            event.id,
            Review {
                camera: event.camera,
                seen: now,
                ended,
                started,
                objects: event.objects,
                alert,
                heard,
                became_alert,
                detections: event.detections,
                let_go: false,
            },
        );
    }

    pub fn request(
        &mut self,
        cameras: &[String],
        request: &Request,
        now: u64,
        id: impl FnOnce() -> String,
    ) {
        let lead = self.before;
        let (near, _) = request.nearest(cameras);
        let by = if request.minutes == 0 {
            StartedKind::Alarm
        } else {
            StartedKind::Request
        };
        let incident = self.opened(by, now, id);
        incident.last_activity = now;
        if incident.reasons.last() != Some(&request.reason) && incident.reasons.len() < 32 {
            incident.reasons.push(request.reason.clone());
        }
        let mut asked = Asked {
            at: now,
            minutes: request.minutes,
            reason: request.reason.clone(),
            near: near.clone(),
            lead_up: (lead > 0).then(|| now.saturating_sub(lead)),
            cameras: cameras.to_vec(),
            own_message: false,
            answered: false,
        };
        let back: Vec<u64> = asked.looks_back().collect();
        asked.own_message =
            request.minutes > 0 && !incident.is_repeated(&request.reason, cameras, now);
        if asked.own_message {
            incident.untold.push(asked.clone());
        }
        if incident.requests.len() < 32 || asked.own_message {
            incident.requests.push(asked);
        }
        for camera in nearest_first(cameras, &near) {
            incident.join(camera, now);
            if !incident.cameras.contains(camera) {
                continue;
            }
            incident.look(camera);
            incident.look_before(camera, now, lead, now);
            let mut waiting = incident.shots.iter().filter(|shot| shot.is_recorded());
            if waiting.any(|shot| shot.camera == *camera) {
                continue;
            }
            let shots = back.iter().map(|at| Shot::recorded(camera, *at));
            incident.shots.extend(shots);
        }
    }

    pub fn knows_review(&self, id: &str) -> bool {
        self.open()
            .is_some_and(|incident| incident.reviews.contains_key(id))
    }

    pub fn drop_reviews(&mut self, now: u64, keep: impl Fn(&Review) -> bool) {
        if let Some(id) = self.open().map(|incident| incident.id.clone())
            && let Some(incident) = self.get_mut(&id)
        {
            for review in incident.reviews.values_mut() {
                if !review.ended && !keep(review) {
                    review.ended = true;
                    review.let_go = true;
                    incident.last_activity = now;
                }
            }
        }
    }

    pub fn abandon(&mut self, now: u64) {
        for incident in &mut self.incidents {
            incident.ended.get_or_insert(now);
            incident.shots.clear();
            for message in &mut incident.messages {
                message.address(&[], now);
            }
            self.changed.insert(incident.id.clone());
        }
        if let Some((_, open)) = &mut self.latest {
            *open = false;
        }
    }

    pub fn tick(&mut self, now: u64, people: &[String]) {
        for incident in &mut self.incidents {
            let was_open = incident.is_open();
            let alone = self
                .going_on
                .values()
                .all(|(camera, _)| incident.cameras.contains(camera));
            let mut changed = incident.tick(now, self.brief, alone, self.ai);
            if was_open && !incident.is_open() {
                self.ended.push(incident.id.clone());
            }
            if !self.holding {
                for message in &mut incident.messages {
                    changed |= message.address(people, now);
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

    pub fn next_shot(&self, now: u64) -> Option<(String, Shot)> {
        let incident = self.open()?;
        let shot = incident
            .shots
            .iter()
            .filter(|shot| shot.is_ready(now))
            .min_by_key(|shot| (shot.at.is_some(), shot.lead_up.is_none()))?;
        Some((incident.id.clone(), shot.clone()))
    }

    pub fn shot_saved(&mut self, id: &str, shot: &Shot, still: Still) {
        if let Some(incident) = self.get_mut(id) {
            incident.shots.retain(|waiting| waiting != shot);
            incident.stills.push(still);
        }
    }

    pub fn shot_failed(&mut self, id: &str, shot: &Shot, unreachable: bool, now: u64) {
        if let Some(incident) = self.get_mut(id) {
            incident.shots.retain(|waiting| waiting != shot);
            if shot.at.is_some() {
                if unreachable {
                    incident
                        .shots
                        .retain(|waiting| waiting.at.is_none() || waiting.lead_up.is_some());
                }
                if let Some(LeadUp { until, .. }) = shot.lead_up
                    && now + LEAD_UP_GAP <= until
                {
                    incident.shots.push(Shot {
                        lead_up: Some(LeadUp {
                            next: now + LEAD_UP_GAP,
                            until,
                        }),
                        ..shot.clone()
                    });
                }
            } else if shot.tries + 1 < LIVE_TRIES {
                incident.shots.push(Shot {
                    tries: shot.tries + 1,
                    ..shot.clone()
                });
            }
        }
    }

    pub fn stale_review(&self, now: u64, age: u64) -> Option<String> {
        self.open()?
            .reviews
            .iter()
            .filter(|(_, review)| !review.ended && now >= review.seen + age)
            .min_by_key(|(_, review)| review.seen)
            .map(|(id, _)| id.clone())
    }

    pub fn review_checked(&mut self, review: &str, ended: bool, now: u64) {
        if ended {
            self.going_on.remove(review);
            self.finished.insert(review.into());
        }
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

    pub fn start_send(&mut self, person: &str, now: u64) -> Option<(String, usize, Outgoing)> {
        let (incident, index) = self
            .incidents
            .iter()
            .enumerate()
            .filter_map(|(incident, value)| {
                let ready = |message: &Outgoing| {
                    let send = message.to.as_ref().and_then(|to| to.get(person));
                    send.is_some_and(|send| send.is_ready(now))
                        && message.held_until.is_none_or(|until| now >= until)
                };
                let messages = &value.messages;
                let first = messages.iter().position(|m| m.waits_for(person))?;
                let index = if ready(&messages[first]) {
                    first
                } else {
                    let urgent = |m: &Outgoing| m.is_urgent() && ready(m);
                    messages.iter().position(urgent)?
                };
                Some((messages[index].priority != LOUD, incident, index))
            })
            .min()
            .map(|(_, incident, index)| (incident, index))?;
        let incident = &mut self.incidents[incident];
        if let Some(to) = &mut incident.messages[index].to {
            to.begin(person);
        }
        self.changed.insert(incident.id.clone());
        Some((incident.id.clone(), index, incident.messages[index].clone()))
    }

    pub fn sent(&mut self, person: &str, id: &str, index: usize, delivered: bool, now: u64) {
        if let Some(message) = self
            .get_mut(id)
            .and_then(|incident| incident.messages.get_mut(index))
            && let Some(to) = &mut message.to
        {
            to.done(person, delivered, now, LONGEST_WAIT);
            message.sum_up(now);
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::security::{Place, Seen, Sighting};

    const ME: &str = "me";

    fn me() -> [String; 1] {
        [ME.into()]
    }

    fn event(id: &str, camera: &str, stage: Stage) -> ReviewEvent {
        ReviewEvent {
            id: id.into(),
            camera: camera.into(),
            severity: Severity::Alert,
            stage,
            objects: vec!["person".into()],
            detections: Vec::new(),
        }
    }

    fn request(minutes: u8) -> Request {
        Request {
            cameras: Vec::new(),
            group: None,
            near: Vec::new(),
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
            close: false,
        }
    }

    fn take_shots(engine: &mut Engine, now: u64) -> Vec<Shot> {
        let mut taken = Vec::new();
        while let Some((id, shot)) = engine.next_shot(now) {
            engine.shot_saved(&id, &shot, still(&shot.camera, shot.at.unwrap_or(now)));
            taken.push(shot);
        }
        taken
    }

    fn deliver(engine: &mut Engine, now: u64) -> Vec<Outgoing> {
        let mut out = Vec::new();
        while let Some((id, index, message)) = engine.start_send(ME, now) {
            engine.sent(ME, &id, index, true, now);
            out.push(message);
        }
        out
    }

    #[test]
    fn an_alert_sends_a_loud_picture_then_silent_updates_and_an_end() {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        engine.tick(1000, &me());
        assert!(
            engine.start_send(ME, 1000).is_none(),
            "waits for its picture"
        );
        assert_eq!(take_shots(&mut engine, 1001).len(), 1);
        engine.tick(1001, &me());
        let first = deliver(&mut engine, 1001);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].title, "Alert at Front door");
        assert_eq!(first[0].priority, 8);
        assert_eq!(first[0].pictures, ["front_door-1001"]);

        engine.review(event("r2", "garage", Stage::New), 1010, || "b".into());
        engine.review(event("r3", "yard", Stage::New), 1020, || "b".into());
        take_shots(&mut engine, 1020);
        engine.tick(1060, &me());
        assert!(deliver(&mut engine, 1060).is_empty(), "once a minute");
        engine.tick(1061, &me());
        let update = deliver(&mut engine, 1061);
        assert_eq!(update.len(), 1);
        assert_eq!(update[0].priority, 2);
        assert!(update[0].body.contains("Now also at: Garage, Yard."));

        for (id, camera) in [("r1", "front_door"), ("r2", "garage"), ("r3", "yard")] {
            engine.review(event(id, camera, Stage::End), 1100, || "b".into());
        }
        take_shots(&mut engine, 1100);
        engine.tick(1219, &me());
        assert!(engine.open().is_some());
        engine.tick(1220, &me());
        assert!(engine.open().is_none());
        let end = deliver(&mut engine, 1220);
        assert_eq!(end[0].title, "Ended: Alert at Front door");
        assert_eq!(end[0].priority, 2);
        assert_eq!(engine.latest(), Some(("a", false)));
        assert_eq!(engine.take_ended()[0].id, "a");
        assert!(engine.take_ended().is_empty(), "one report each");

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
        engine.tick(1002, &me());
        assert!(deliver(&mut engine, 1002).is_empty());
        engine.tick(1003, &me());
        assert!(deliver(&mut engine, 1003)[0].pictures.is_empty());

        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        while let Some((id, shot)) = engine.next_shot(1000) {
            engine.shot_failed(&id, &shot, true, 1000);
        }
        engine.tick(1000, &me());
        assert_eq!(
            deliver(&mut engine, 1000).len(),
            1,
            "nothing left to wait for"
        );
    }

    fn take_shot(engine: &mut Engine, now: u64) {
        let (id, shot) = engine.next_shot(now).unwrap();
        engine.shot_saved(&id, &shot, still(&shot.camera, now));
    }

    #[test]
    fn the_first_alert_waits_for_each_camera_and_late_pictures_follow() {
        let cameras = ["front_door", "garage", "yard", "gate"].map(String::from);
        let mut engine = Engine::default();
        engine.request(&cameras, &request(1), 1000, || "a".into());
        for now in [1000, 1001, 1002] {
            engine.tick(now, &me());
            assert!(engine.start_send(ME, now).is_none());
            take_shot(&mut engine, now);
        }
        engine.tick(1002, &me());
        assert!(engine.start_send(ME, 1002).is_none(), "the gate is missing");
        engine.tick(1003, &me());
        assert_eq!(deliver(&mut engine, 1003)[0].pictures.len(), 3);
        take_shot(&mut engine, 1004);
        engine.tick(1062, &me());
        assert!(deliver(&mut engine, 1062).is_empty());
        engine.tick(1063, &me());
        let update = deliver(&mut engine, 1063);
        assert_eq!(update[0].pictures, ["gate-1004"]);
        assert_eq!(update[0].priority, 2);
        assert!(update[0].body.ends_with("More pictures: Gate."));
        engine.tick(1123, &me());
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
        engine.tick(1001, &me());
        assert_eq!(deliver(&mut engine, 1001)[0].pictures.len(), 4);
    }

    #[test]
    fn a_camera_that_joins_late_is_named_with_its_picture() {
        let start = || {
            let mut engine = Engine::default();
            engine.review(event("r1", "yard", Stage::New), 1000, || "a".into());
            take_shots(&mut engine, 1001);
            engine.tick(1001, &me());
            deliver(&mut engine, 1001);
            engine.review(event("r2", "garage", Stage::New), 1300, || "b".into());
            engine.tick(1300, &me());
            assert!(
                engine.start_send(ME, 1300).is_none(),
                "waits for its picture"
            );
            engine
        };
        let mut engine = start();
        take_shots(&mut engine, 1301);
        engine.tick(1301, &me());
        let update = deliver(&mut engine, 1301);
        assert_eq!(update[0].pictures, ["garage-1301"]);
        assert!(update[0].body.contains("Now also at: Garage."));

        let mut engine = start();
        engine.tick(1302, &me());
        assert!(engine.start_send(ME, 1302).is_none());
        engine.tick(1303, &me());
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
        assert_eq!(front, [9800, 9600, 9520]);
        engine.tick(10_001, &me());
        let first = deliver(&mut engine, 10_001);
        assert_eq!(first[0].title, "Gate beam");
        assert_eq!(first[0].pictures.len(), 2);
        engine.tick(10_121, &me());
        assert!(engine.open().is_none());
    }

    fn beam(near: &[&str], before: u64) -> Engine {
        let mut engine = Engine {
            before,
            ..Engine::default()
        };
        let asked = Request {
            near: near.iter().map(|name| (*name).into()).collect(),
            ..request(10)
        };
        let cameras = ["back", "bins", "drive", "front", "gate"].map(String::from);
        engine.request(&cameras, &asked, 10_000, || "a".into());
        engine
    }

    fn order(engine: &mut Engine) -> Vec<(String, Option<u64>)> {
        let shots = take_shots(engine, 10_000);
        shots.into_iter().map(|s| (s.camera, s.at)).collect()
    }

    #[test]
    fn the_nearest_camera_comes_first_live_then_before_the_trigger() {
        let taken = order(&mut beam(&["gate"], 5));
        let cameras: Vec<_> = taken.iter().map(|(camera, _)| camera.as_str()).collect();
        assert_eq!(cameras[..3], ["gate", "back", "bins"]);
        assert!(taken[..5].iter().all(|(_, at)| at.is_none()));
        assert_eq!(cameras[5..7], ["gate", "back"]);
        assert!(taken[5..10].iter().all(|(_, at)| *at == Some(9995)));
        assert_eq!(taken[10], ("gate".into(), Some(9800)));
        assert_eq!(taken.len(), 25);

        let without = order(&mut beam(&[], 0));
        assert_eq!(without.len(), 20);
        assert_eq!(without[0], ("back".into(), None));
        assert!(without.iter().all(|(_, at)| *at != Some(9995)));
    }

    #[test]
    fn a_picture_before_the_trigger_is_tried_for_half_a_minute() {
        let mut engine = beam(&["gate"], 5);
        let mut tried = Vec::new();
        for now in 10_000..10_060 {
            while let Some((id, shot)) = engine.next_shot(now) {
                if shot.at == Some(9995) {
                    engine.shot_failed(&id, &shot, now % 2 == 0, now);
                    if shot.camera == "gate" {
                        tried.push(now - 10_000);
                    }
                } else {
                    engine.shot_saved(&id, &shot, still(&shot.camera, shot.at.unwrap_or(now)));
                }
            }
            let waits = !engine.open().unwrap().pictures_are_in(now);
            assert!(!waits, "a second try holds nothing back");
        }
        assert_eq!(tried, [0, 5, 10, 15, 20, 25, 30]);
        engine.tick(10_120, &me());
        assert!(engine.open().is_none());
    }

    #[test]
    fn a_camera_that_sees_something_gets_its_lead_up_once() {
        let mut engine = Engine {
            before: 5,
            ..Engine::default()
        };
        for stage in [Stage::New, Stage::Update] {
            engine.review(event("r1", "gate", stage), 1000, || "a".into());
        }
        let shots = take_shots(&mut engine, 1000);
        let times: Vec<_> = shots.iter().map(|shot| shot.at).collect();
        assert_eq!(times, [None, Some(995)]);
    }

    #[test]
    fn a_restart_resumes_the_incident_and_sends_nothing_twice() {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &me());
        engine.start_send(ME, 1000).unwrap();
        let saved = engine.take_changed();
        let text = serde_json::to_string(&saved).unwrap();
        let mut engine = Engine::resume(serde_json::from_str(&text).unwrap(), 1010);
        engine.tick(1010, &me());
        assert!(deliver(&mut engine, 1010).is_empty());
        assert_eq!(engine.open().unwrap().id, "a");
        engine.review(event("r1", "front_door", Stage::End), 1020, || "b".into());
        engine.tick(1140, &me());
        assert_eq!(deliver(&mut engine, 1140)[0].kind, Kind::End);
    }

    #[test]
    fn failed_sends_are_retried_in_order_and_new_first_alerts_go_ahead() {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request(1), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &me());
        let (id, index, _) = engine.start_send(ME, 1000).unwrap();
        engine.sent(ME, &id, index, false, 1000);
        assert!(engine.start_send(ME, 1001).is_none());
        assert_eq!(engine.start_send(ME, 1002).unwrap().2.kind, Kind::First);
        engine.sent(ME, &id, index, true, 1002);
        engine.tick(1120, &me());
        engine.request(&["yard".into()], &request(1), 1121, || "b".into());
        take_shots(&mut engine, 1121);
        engine.tick(1121, &me());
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
        engine.tick(5000, &me());
        assert!(engine.open().is_some());
        take_shots(&mut engine, 5000);
        engine.review_checked("r1", true, 5000);
        engine.tick(5120, &me());
        assert!(engine.open().is_none());
    }

    #[test]
    fn without_gotify_nothing_waits_to_be_sent_later() {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request(1), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &[]);
        engine.tick(1001, &me());
        assert!(engine.start_send(ME, 1001).is_none());
    }

    #[test]
    fn turning_analysis_off_lets_the_incident_run_out() {
        let mut engine = Engine::default();
        engine.review(event("r1", "yard", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.drop_reviews(1030, |review| review.camera == "gate");
        engine.tick(1149, &me());
        assert!(engine.open().is_some());
        engine.tick(1150, &me());
        assert!(engine.open().is_none());
    }

    #[test]
    fn names_from_outside_cannot_write_markdown() {
        assert_eq!(plain("a](http://x) *b*"), "a\\]\\(http:\\/\\/x\\) \\*b\\*");
    }

    fn answered(threat: Option<Threat>, at: u64) -> Assessed {
        Assessed {
            about: None,
            result: Assessment {
                threat,
                seen: "A *person*.".into(),
                ..Assessment::failed(at, "They wait.".into(), "AI".into())
            },
            evidence: String::new(),
            stills: Vec::new(),
        }
    }

    fn sighting(person: Seen) -> Sighting {
        Sighting {
            person,
            person_where: Place::OnProperty,
            vehicle: Seen::No,
            vehicle_where: Place::Nowhere,
            vehicle_moving: Seen::No,
        }
    }

    fn assess(
        engine: &mut Engine,
        person: Seen,
        threat: Option<Threat>,
        now: u64,
    ) -> Vec<Outgoing> {
        let mut new = Assessed {
            stills: engine.open().unwrap().stills.clone(),
            ..answered(threat, now)
        };
        new.result.sighting = threat.map(|_| sighting(person));
        let id = engine.open().unwrap().id.clone();
        engine.assessed(&id, new, now);
        engine.tick(now, &me());
        deliver(engine, now)
    }

    fn alerted(now: u64) -> Engine {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), now, || "a".into());
        take_shots(&mut engine, now);
        engine.tick(now, &me());
        deliver(&mut engine, now);
        engine
    }

    fn watched(now: u64) -> Engine {
        let mut engine = Engine {
            ai: true,
            ..Engine::default()
        };
        engine.review(event("r1", "front_door", Stage::New), now, || "a".into());
        take_shots(&mut engine, now);
        engine.tick(now + 10, &me());
        assert!(deliver(&mut engine, now + 10).is_empty(), "not confirmed");
        engine
    }

    fn end(engine: &mut Engine, now: u64) -> Vec<Outgoing> {
        engine.review(event("r1", "front_door", Stage::End), now, || "b".into());
        take_shots(engine, now);
        engine.tick(now + QUIET, &me());
        assert!(engine.open().is_none());
        deliver(engine, now + QUIET)
    }

    #[test]
    fn an_unconfirmed_alert_sends_nothing_and_is_saved() {
        let mut engine = watched(1000);
        for (seen, threat) in [
            (Seen::No, Some(Threat::None)),
            (Seen::Unclear, Some(Threat::High)),
            (Seen::No, None),
        ] {
            assert!(assess(&mut engine, seen, threat, 1010).is_empty());
        }
        engine.review(event("r2", "yard", Stage::New), 1020, || "b".into());
        engine.review(event("r2", "yard", Stage::End), 1021, || "b".into());
        engine.tick(1090, &me());
        assert!(deliver(&mut engine, 1090).is_empty());
        assert!(end(&mut engine, 1100).is_empty());
        let ended = engine.take_ended().remove(0);
        assert!(!ended.is_told() && ended.assessments.len() == 3);
        assert_eq!(engine.take_changed().len(), 1, "saved");
    }

    #[test]
    fn a_confirmed_alert_sounds_only_at_medium_and_high() {
        for (threat, priority) in [
            (Threat::None, SILENT),
            (Threat::Low, SILENT),
            (Threat::Medium, LOUD),
            (Threat::High, LOUD),
        ] {
            let mut engine = watched(1000);
            assess(&mut engine, Seen::Unclear, Some(Threat::Low), 1010);
            let sent = assess(&mut engine, Seen::Yes, Some(threat), 1020);
            assert_eq!(sent.len(), 1);
            assert_eq!(sent[0].priority, priority, "{threat:?}");
            assert!(assess(&mut engine, Seen::Yes, Some(threat), 1070).is_empty());
            assert_eq!(end(&mut engine, 1100)[0].kind, Kind::End);
            assert!(engine.take_ended()[0].is_told());
        }
    }

    #[test]
    fn a_changed_threat_is_sent_and_not_assessed_never_is() {
        let mut engine = watched(1000);
        let mut at = 1010;
        let mut next = |threat| {
            at += 60;
            let sent = assess(&mut engine, Seen::Yes, threat, at);
            sent.into_iter()
                .map(|message| (message.title, message.priority, message.body))
                .collect::<Vec<_>>()
        };
        let low = next(Some(Threat::Low));
        assert_eq!(low[0].0, "Low threat: Alert at Front door");
        assert!(low[0].2.contains("A \\*person\\*.") && low[0].2.contains("They wait."));
        assert_eq!(next(Some(Threat::High))[0].1, LOUD);
        assert!(next(None).is_empty());
        assert!(next(Some(Threat::High)).is_empty(), "it was sent");
        assert_eq!(next(Some(Threat::None))[0].1, SILENT);
        assert_eq!(next(Some(Threat::High))[0].1, LOUD);
        assert!(next(None).is_empty());
        let ended = end(&mut engine, at + 60);
        assert!(
            ended[0]
                .body
                .contains("Most serious assessment: High threat.")
        );
    }

    fn look(
        engine: &mut Engine,
        cameras: &[&str],
        person: Seen,
        threat: Option<Threat>,
        now: u64,
    ) -> Vec<(String, u8)> {
        let mut new = answered(threat, now);
        new.result.sighting = threat.map(|_| sighting(person));
        if let Some(threat) = threat {
            new.result.title = format!("{} on {}", threat.name(), cameras.join(" and "));
        }
        new.about = Some(About {
            cameras: cameras.iter().map(|camera| (*camera).into()).collect(),
            requests: engine.open().unwrap().requests.len(),
        });
        engine.assessed("a", new, now);
        engine.tick(now, &me());
        let mut sent = deliver(engine, now);
        sent.retain(|message| message.kind == Kind::Assessment);
        sent.into_iter().map(|m| (m.title, m.priority)).collect()
    }

    fn beam_on_three(brief: Option<Brief>) -> Engine {
        let mut engine = Engine {
            ai: true,
            brief,
            ..Engine::default()
        };
        let asked = Request {
            near: vec!["gate".into()],
            reason: "Gate beam".into(),
            ..request(1)
        };
        let cameras = ["gate", "yard", "drive"].map(String::from);
        engine.request(&cameras, &asked, 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &me());
        deliver(&mut engine, 1000);
        engine
    }

    fn level_now(engine: &Engine) -> Option<Threat> {
        engine.assessment().unwrap().threat
    }

    const FAR: [&str; 2] = ["yard", "drive"];

    #[test]
    fn an_empty_camera_does_not_take_back_what_another_shows() {
        for brief in [None, Some(Brief { ai: true, ..BRIEF })] {
            let mut engine = beam_on_three(brief);
            let high = look(&mut engine, &["gate"], Seen::Yes, Some(Threat::High), 1010);
            assert_eq!(high.len(), 1);
            assert!(high[0].0.starts_with("High threat") && high[0].1 == LOUD);
            for at in [1015, 1100] {
                let empty = look(&mut engine, &FAR, Seen::No, Some(Threat::None), at);
                assert!(empty.is_empty(), "{empty:?}");
                assert_eq!(level_now(&engine), Some(Threat::High));
                let same = look(
                    &mut engine,
                    &["gate"],
                    Seen::Yes,
                    Some(Threat::High),
                    at + 5,
                );
                assert!(same.is_empty(), "{same:?}");
            }
            let text = serde_json::to_string(&engine.take_changed()).unwrap();
            let resumed = Engine::resume(serde_json::from_str(&text).unwrap(), 1120);
            assert_eq!(level_now(&resumed), Some(Threat::High));
            let lower = look(&mut engine, &["gate"], Seen::No, Some(Threat::None), 1160);
            assert_eq!(lower.len(), 1, "the same camera");
            assert!(lower[0].0.starts_with("No threat") && lower[0].1 == SILENT);
            assert_eq!(level_now(&engine), Some(Threat::None));
        }
    }

    #[test]
    fn a_threat_that_drops_to_what_another_camera_shows_says_that() {
        let mut engine = beam_on_three(Some(Brief { ai: true, ..BRIEF }));
        look(&mut engine, &FAR, Seen::Yes, Some(Threat::Medium), 1010);
        let high = look(&mut engine, &["gate"], Seen::Yes, Some(Threat::High), 1015);
        assert_eq!(high, [("High threat: high on gate".into(), LOUD)]);
        let lower = look(&mut engine, &["gate"], Seen::No, Some(Threat::None), 1070);
        let medium = "Medium threat: medium on yard and drive";
        assert_eq!(lower, [(medium.into(), SILENT)]);
        assert_eq!(level_now(&engine), Some(Threat::Medium));
    }

    #[test]
    fn someone_on_another_camera_is_told_once_the_first_is_empty() {
        let mut engine = watched(1000);
        let high = look(
            &mut engine,
            &["front_door"],
            Seen::Yes,
            Some(Threat::High),
            1010,
        );
        assert_eq!(high[0].1, LOUD);
        let low =
            |engine: &mut Engine, at| look(engine, &["yard"], Seen::Yes, Some(Threat::Low), at);
        assert!(low(&mut engine, 1020).is_empty(), "the other is worse");
        let empty = look(
            &mut engine,
            &["front_door"],
            Seen::No,
            Some(Threat::None),
            1070,
        );
        assert!(empty.is_empty(), "not confirmed");
        assert_eq!(level_now(&engine), Some(Threat::Low));
        let low = low(&mut engine, 1080);
        assert_eq!(low, [("Low threat: Alert at Front door".into(), SILENT)]);
    }

    #[test]
    fn a_camera_that_could_not_be_assessed_is_not_called_safe() {
        let mut engine = beam_on_three(None);
        look(&mut engine, &["gate"], Seen::No, Some(Threat::None), 1010);
        assert!(look(&mut engine, &FAR, Seen::No, None, 1015).is_empty());
        look(&mut engine, &["gate"], Seen::No, Some(Threat::None), 1020);
        assert_eq!(level_now(&engine), None, "the others are not known");
        look(&mut engine, &["gate"], Seen::Yes, Some(Threat::High), 1030);
        assert_eq!(level_now(&engine), Some(Threat::High));
        look(&mut engine, &["gate"], Seen::No, None, 1040);
        assert_eq!(level_now(&engine), None, "nor is the gate now");
        for at in [1050, 1060] {
            look(&mut engine, &FAR, Seen::No, None, at);
            look(&mut engine, &["gate"], Seen::No, None, at);
        }
        assert_eq!(engine.open().unwrap().assessments.len(), 6);
    }

    #[test]
    fn the_end_has_the_most_serious_confirmed_threat() {
        for brief in [None, Some(BRIEF)] {
            let mut engine = beam_on_three(brief);
            look(
                &mut engine,
                &["gate"],
                Seen::Yes,
                Some(Threat::Medium),
                1010,
            );
            look(&mut engine, &FAR, Seen::Unclear, Some(Threat::High), 1015);
            look(&mut engine, &FAR, Seen::No, Some(Threat::None), 1060);
            look(&mut engine, &["gate"], Seen::No, Some(Threat::None), 1070);
            engine.tick(1400, &me());
            let incident = &engine.take_ended()[0];
            assert_eq!(incident.known_threat(), Some(Threat::Medium));
            assert_eq!(incident.subject(), "Medium on gate");
            let end = incident.messages.last().unwrap();
            assert!(end.body.contains("Medium threat"), "{}", end.body);
            if brief.is_some() {
                assert_eq!(end.title, "Ended: medium on gate");
            }
            assert_eq!(level_now(&engine), Some(Threat::None), "it is over");
        }
    }

    fn ask(engine: &mut Engine, reason: &str, camera: &str, now: u64) -> Vec<Outgoing> {
        let asked = Request {
            reason: reason.into(),
            ..request(1)
        };
        engine.request(&[camera.into()], &asked, now, || "a".into());
        take_shots(engine, now);
        engine.tick(now, &me());
        deliver(engine, now)
    }

    fn told(sent: &[Outgoing]) -> Vec<(&str, u8)> {
        let told = sent.iter();
        told.map(|message| (message.title.as_str(), message.priority))
            .collect()
    }

    #[test]
    fn a_request_with_a_new_reason_sounds_during_an_open_incident() {
        for ai in [true, false] {
            for brief in [None, Some(Brief { ai, ..BRIEF })] {
                let mut engine = Engine {
                    ai,
                    brief,
                    ..Engine::default()
                };
                let beam = ask(&mut engine, "Gate beam", "yard", 1000);
                assert_eq!(told(&beam), [("Gate beam", LOUD)]);
                let window = ask(&mut engine, "Kitchen window broken", "yard", 1030);
                assert_eq!(told(&window), [("Kitchen window broken", LOUD)]);
                assert_eq!(window[0].pictures, ["yard-1030"], "a new picture");
                let other = ask(&mut engine, "Panic button", "hall", 1035);
                assert_eq!(told(&other), [("Panic button", LOUD)]);
                assert_eq!(other[0].pictures, ["hall-1035"]);
                assert_eq!(engine.open().unwrap().id, "a");
                engine.tick(1094, &me());
                assert!(deliver(&mut engine, 1094).is_empty(), "nothing is left");
                engine.tick(1200, &me());
                let end = deliver(&mut engine, 1500);
                assert!(end[0].title.to_lowercase().contains("panic button"));
            }
        }
    }

    #[test]
    fn an_answer_has_the_reason_of_its_own_request() {
        let mut engine = Engine {
            ai: true,
            ..Engine::default()
        };
        let answer = |engine: &mut Engine, camera: &str, shows: u64, threat| {
            let mut new = answered(Some(threat), shows + 9);
            new.stills = vec![still(camera, shows)];
            engine.assessed("a", new, shows + 9);
            engine.tick(shows + 9, &me());
            let sent = deliver(engine, shows + 9);
            sent.into_iter()
                .map(|message| (message.title, message.priority))
                .collect::<Vec<_>>()
        };
        let one = |title: &str, priority| vec![(title.to_string(), priority)];
        ask(&mut engine, "Gate beam", "yard", 1000);
        let sent = answer(&mut engine, "yard", 1001, Threat::None);
        assert_eq!(sent, one("No threat: Gate beam", SILENT));
        ask(&mut engine, "Panic button", "hall", 1020);
        ask(&mut engine, "Panic button", "hall", 1021);
        let sent = answer(&mut engine, "yard", 1012, Threat::Low);
        assert_eq!(sent, one("Low threat: Gate beam", SILENT), "a late one");
        let sent = answer(&mut engine, "hall", 1022, Threat::Low);
        assert_eq!(sent, one("Low threat: Panic button", SILENT), "its own");
        assert!(answer(&mut engine, "hall", 1030, Threat::Low).is_empty());
        let sent = answer(&mut engine, "hall", 1040, Threat::High);
        assert_eq!(sent, one("High threat: Panic button", LOUD));
    }

    #[test]
    fn requests_are_each_answered_also_out_of_order() {
        for brief in [None, Some(Brief { ai: true, ..BRIEF })] {
            let mut engine = Engine {
                ai: true,
                brief,
                ..Engine::default()
            };
            ask(&mut engine, "Gate beam", "yard", 1000);
            ask(&mut engine, "Kitchen window broken", "hall", 1002);
            let text = serde_json::to_string(&engine.take_changed()).unwrap();
            let mut engine = Engine {
                ai: true,
                brief,
                ..Engine::resume(serde_json::from_str(&text).unwrap(), 1003)
            };
            let mut answer = |camera: &str, shows: u64, threat| {
                let mut new = answered(Some(threat), shows + 9);
                new.stills = vec![still(camera, shows)];
                engine.assessed("a", new, 1020);
                engine.tick(1020, &me());
                let sent = deliver(&mut engine, 1020);
                let sent = sent.into_iter().map(|m| (m.title, m.priority));
                sent.collect::<Vec<_>>()
            };
            let hall = answer("hall", 1003, Threat::Medium);
            assert_eq!(hall.len(), 1);
            assert!(hall[0].0.to_lowercase().contains("kitchen window"));
            let yard = answer("yard", 1001, Threat::Medium);
            assert_eq!(yard.len(), 1, "the earlier request has its answer");
            assert!(yard[0].0.to_lowercase().contains("gate beam"));
            assert_eq!(yard[0].1, LOUD);
            assert!(answer("yard", 1004, Threat::Medium).is_empty());
            assert!(answer("hall", 1005, Threat::Medium).is_empty());
        }
    }

    #[test]
    fn an_answer_names_the_request_that_waits_for_it() {
        let mut engine = Engine {
            ai: true,
            ..Engine::default()
        };
        ask(&mut engine, "Gate beam", "yard", 1000);
        let panic = Request {
            reason: "Panic button".into(),
            ..request(1)
        };
        engine.request(&["yard".into(), "hall".into()], &panic, 1002, || "a".into());
        take_shots(&mut engine, 1002);
        engine.tick(1002, &me());
        deliver(&mut engine, 1002);
        for (camera, title) in [
            ("hall", "No threat: Panic button"),
            ("yard", "No threat: Gate beam"),
        ] {
            let mut new = answered(Some(Threat::None), 1010);
            new.stills = vec![still(camera, 1003)];
            engine.assessed("a", new, 1010);
            engine.tick(1010, &me());
            assert_eq!(told(&deliver(&mut engine, 1010)), [(title, SILENT)]);
        }
    }

    #[test]
    fn the_same_reason_at_another_camera_sounds() {
        let mut engine = Engine::default();
        for (camera, at, sounds) in [
            ("yard", 1000, true),
            ("garage", 1100, true),
            ("yard", 1130, false),
            ("garage", 1160, false),
        ] {
            let sent = ask(&mut engine, "Gate beam", camera, at);
            let expected: &[(&str, u8)] = if sounds { &[("Gate beam", LOUD)] } else { &[] };
            assert_eq!(told(&sent), expected, "{camera} at {at}");
        }
        let both = Request {
            reason: "Gate beam".into(),
            ..request(1)
        };
        engine.request(&["yard".into(), "hall".into()], &both, 1200, || "a".into());
        take_shots(&mut engine, 1200);
        engine.tick(1200, &me());
        let sent = deliver(&mut engine, 1200);
        assert_eq!(told(&sent), [("Gate beam", LOUD)], "the hall is new");
        assert!(ask(&mut engine, "Gate beam", "hall", 1230).is_empty());
    }

    #[test]
    fn the_same_reason_sends_one_message_in_ten_minutes() {
        let mut engine = Engine::default();
        let mut sent = Vec::new();
        for at in (1000..2260).step_by(30) {
            let reason = if at == 1300 {
                "Panic button"
            } else {
                "Gate beam"
            };
            let new = ask(&mut engine, reason, "yard", at);
            sent.extend(new.into_iter().map(|message| (at, message.title)));
        }
        let times: Vec<_> = sent.iter().map(|(at, _)| *at).collect();
        assert_eq!(times, [1000, 1300, 1600, 2200]);
        assert_eq!(sent[1].1, "Panic button");
        assert_eq!(engine.open().unwrap().id, "a", "all in one incident");
    }

    #[test]
    fn a_request_sounds_after_a_silent_visitor_and_keeps_other_cameras_for_later() {
        let mut engine = watched(1000);
        let visitor = assess(&mut engine, Seen::Yes, Some(Threat::None), 1010);
        assert_eq!(visitor[0].priority, SILENT);
        engine.review(event("r2", "garage", Stage::New), 1020, || "b".into());
        let panic = ask(&mut engine, "Panic button", "hall", 1021);
        assert_eq!(told(&panic), [("Panic button", LOUD)]);
        engine.tick(1081, &me());
        let update = deliver(&mut engine, 1081);
        assert!(update[0].body.contains("Now also at: Garage"));
    }

    #[test]
    fn two_requests_at_once_each_send_their_message_also_after_a_restart() {
        let mut engine = Engine::default();
        for reason in ["Gate beam", "Panic button"] {
            let asked = Request {
                reason: reason.into(),
                ..request(1)
            };
            engine.request(&["yard".into()], &asked, 1000, || "a".into());
        }
        let text = serde_json::to_string(&engine.take_changed()).unwrap();
        let mut engine = Engine::resume(serde_json::from_str(&text).unwrap(), 1002);
        engine.tick(1002, &me());
        assert!(deliver(&mut engine, 1002).is_empty(), "their pictures");
        engine.tick(1003, &me());
        let sent = deliver(&mut engine, 1003);
        assert_eq!(told(&sent), [("Gate beam", LOUD), ("Panic button", LOUD)]);
    }

    #[test]
    fn a_request_sounds_at_once_and_its_answer_follows() {
        let mut engine = Engine {
            ai: true,
            ..Engine::default()
        };
        engine.request(&["yard".into()], &request(1), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &me());
        assert_eq!(deliver(&mut engine, 1000)[0].priority, LOUD);
        let sent = assess(&mut engine, Seen::No, Some(Threat::Low), 1010);
        assert_eq!(sent[0].priority, SILENT);
    }

    pub(in crate::security) fn went_off(at: u64, sensors: &[&str]) -> Alarm {
        let sensors = sensors.iter().map(|name| AlarmSensor {
            name: (*name).into(),
            at,
        });
        Alarm {
            at,
            mode: Some("armed_away".into()),
            sensors: sensors.collect(),
        }
    }

    #[test]
    fn an_alarm_s_message_names_its_sensor_first() {
        for brief in [None, Some(BRIEF)] {
            let mut engine = Engine {
                brief,
                ..Engine::default()
            };
            let beam = went_off(1000, &["Main *gate* beam"]);
            engine.alarm(&["yard".into()], beam.clone(), || "a".into());
            let four = went_off(1010, &["A", "B", "C", "D"]);
            engine.alarm(&["yard".into()], four.clone(), || "b".into());
            engine.tick(1010, &me());
            let sent = deliver(&mut engine, 1010);
            let titles: Vec<_> = sent.iter().map(|m| m.title.as_str()).collect();
            assert_eq!(
                titles,
                ["Alarm: Main *gate* beam", "Alarm: A, B, C and 1 more"]
            );
            assert!(sent.iter().all(|m| m.priority == LOUD));
            let lead = format!("It went off at {}. ", brief::at(1000));
            assert!(sent[0].body.starts_with(&lead));
            assert!(!sent[0].body.contains("beam"), "a body is Markdown");
            let incident = engine.open().unwrap();
            assert_eq!(incident.alarms, [beam, four]);
            assert_eq!(incident.headline(), ALARM);
        }
    }

    #[test]
    fn repeated_alarms_keep_the_first_the_latest_and_what_is_not_sent() {
        let mut engine = Engine::default();
        let yard = ["yard".to_string()];
        let ring = |engine: &mut Engine, at: u64| {
            engine.alarm(&yard, went_off(at, &[&format!("S{at}")]), || "a".into());
            engine.tick(at, &me());
        };
        let titles = |engine: &Engine| -> Vec<String> {
            let messages = engine.open().unwrap().messages.iter();
            messages.map(|m| m.title.clone()).collect()
        };
        for at in 1000..1100 {
            ring(&mut engine, at);
            assert_eq!(deliver(&mut engine, at).len(), 1, "each is sent once");
        }
        let alarms = &engine.open().unwrap().alarms;
        assert_eq!((alarms.len(), alarms[0].at), (MAX_ALARMS, 1000));
        assert_eq!(alarms[1].at, 1100 - MAX_ALARMS as u64 + 1);
        assert_eq!(alarms.last().unwrap().at, 1099);
        let kept = titles(&engine);
        assert_eq!(kept.len(), MAX_ALARMS + 1);
        assert_eq!(kept.last().unwrap(), "Alarm: S1099");

        ring(&mut engine, 1100);
        let (id, index, message) = engine.start_send(ME, 1100).unwrap();
        for at in 1101..1150 {
            ring(&mut engine, at);
        }
        assert_eq!(titles(&engine)[index], message.title, "on its way");
        engine.sent(ME, &id, index, false, 1149);
        let sent = deliver(&mut engine, 1200);
        assert_eq!(sent.len(), 50, "nothing unsent is dropped");
        assert_eq!(sent[0].title, "Alarm: S1100");
        ring(&mut engine, 1200);
        assert_eq!(titles(&engine).len(), MAX_ALARMS + 1);
    }

    #[test]
    fn an_incident_saved_before_alarms_had_a_cause_loads() {
        let mut engine = Engine::default();
        engine.alarm(&["yard".into()], went_off(1000, &["Beam"]), || "a".into());
        let mut old = serde_json::to_value(engine.take_changed().remove(0)).unwrap();
        old.as_object_mut().unwrap().remove("alarms").unwrap();
        let old: Incident = serde_json::from_value(old).unwrap();
        assert!(old.alarms.is_empty() && old.requests[0].minutes == 0);
    }

    #[test]
    fn another_sensor_s_alarm_is_sent_at_once_with_or_without_an_ai() {
        for ai in [true, false] {
            for brief in [None, Some(BRIEF)] {
                let mut engine = Engine {
                    ai,
                    brief,
                    ..Engine::default()
                };
                engine.alarm(&["yard".into()], went_off(1000, &[]), || "a".into());
                engine.tick(1000, &me());
                let sent = deliver(&mut engine, 1000);
                assert_eq!(sent.len(), 1);
                assert_eq!(sent[0].priority, LOUD);
                assert_eq!(sent[0].title, "The alarm went off");
                let lead = format!(
                    "It went off at {}. The sensor is not known. ",
                    brief::at(1000)
                );
                assert!(sent[0].body.starts_with(&lead), "{}", sent[0].body);
                engine.tick(1003, &me());
                assert!(deliver(&mut engine, 1003).is_empty(), "once");
            }
        }
        let mut engine = watched(1000);
        engine.alarm(&["yard".into()], went_off(1020, &[]), || "b".into());
        engine.tick(1020, &me());
        assert_eq!(deliver(&mut engine, 1020)[0].kind, Kind::Alarm);
        assert_eq!(engine.open().unwrap().id, "a", "it joins the open one");
        assert_eq!(end(&mut engine, 1100).last().unwrap().kind, Kind::End);
    }

    #[test]
    fn a_lost_ai_is_told_without_starting_the_incident_s_messages() {
        let mut engine = watched(1000);
        engine.tell("a", Some("It is <busy>."), 1020);
        engine.tell("a", None, 1030);
        engine.tick(1030, &me());
        let sent = deliver(&mut engine, 1030);
        let told: Vec<_> = sent.iter().map(|m| (m.kind, m.priority)).collect();
        assert_eq!(told, [(Kind::Notice, LOUD), (Kind::Notice, SILENT)]);
        assert!(sent[0].body.contains("\\<busy\\>"));
        engine.tick(1200, &me());
        assert!(end(&mut engine, 1210).is_empty());
        assert!(!engine.take_ended()[0].is_told());
    }

    #[test]
    fn a_picture_that_misses_a_high_threat_follows_in_an_update() {
        let mut engine = alerted(1000);
        engine.review(event("r2", "garage", Stage::New), 1009, || "b".into());
        let mut high = answered(Some(Threat::High), 1010);
        high.result.sighting = Some(sighting(Seen::Yes));
        engine.assessed("a", high, 1010);
        engine.tick(1010, &me());
        let high = deliver(&mut engine, 1010);
        assert_eq!(high.len(), 1);
        assert_eq!(high[0].priority, LOUD);
        assert!(high[0].body.contains("Garage"));
        assert_eq!(high[0].pictures, ["front_door-1000"]);
        take_shots(&mut engine, 1011);
        engine.tick(1069, &me());
        assert!(deliver(&mut engine, 1069).is_empty());
        engine.tick(1070, &me());
        let update = deliver(&mut engine, 1070);
        assert_eq!(update[0].pictures, ["garage-1011"]);
        assert_eq!(update[0].priority, SILENT);
        assert!(update[0].body.contains("More pictures: Garage."));
    }

    #[test]
    fn an_incident_waits_for_its_answer_and_ends_with_it() {
        let mut engine = alerted(1000);
        engine.review(event("r1", "front_door", Stage::End), 1001, || "b".into());
        engine.hold_open(true);
        engine.tick(1130, &me());
        assert!(engine.open().is_some());
        let mut high = answered(Some(Threat::High), 1140);
        high.result.sighting = Some(sighting(Seen::Yes));
        engine.assessed("a", high, 1140);
        engine.hold_open(false);
        assert_eq!(engine.assessment().unwrap().threat, Some(Threat::High));
        engine.tick(1140, &me());
        assert!(engine.open().is_none());
        let sent = deliver(&mut engine, 1140);
        assert_eq!(sent[0].priority, LOUD);
        assert!(
            sent[1]
                .body
                .contains("Most serious assessment: High threat.")
        );

        let text = serde_json::to_string(&engine.take_changed()).unwrap();
        let mut engine = Engine::resume(serde_json::from_str(&text).unwrap(), 1150);
        assert!(engine.assessment().is_some());
        engine.review(event("r9", "yard", Stage::New), 1160, || "c".into());
        assert!(engine.assessment().is_none());
    }

    const BRIEF: Brief = Brief {
        cameras: 3,
        ai: true,
        report: true,
    };

    fn brief_alert() -> Engine {
        let mut engine = Engine {
            brief: Some(BRIEF),
            ..Engine::default()
        };
        let new = event("r1", "front_gate", Stage::New);
        engine.notice(&new, 1000);
        engine.review(new, 1000, || "1000-ab".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &me());
        let first = deliver(&mut engine, 1000);
        assert_eq!(first[0].title, "Person at the front gate");
        assert!(first[0].brief && first[0].body.contains("Nobody else"));
        assert_eq!((first[0].priority, first[0].pictures.len()), (LOUD, 1));
        engine
    }

    fn end_briefly(engine: &mut Engine) {
        engine.review(event("r1", "front_gate", Stage::End), 1180, || "b".into());
        take_shots(engine, 1180);
        engine.tick(1300, &me());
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
        let high = assess(&mut engine, Seen::Yes, Some(Threat::High), 1001);
        assert!(high[0].title.starts_with("High threat: "));
        assert_eq!((high[0].priority, high[0].pictures.len()), (LOUD, 1));
        engine.review(event("r2", "driveway", Stage::New), 1120, || "b".into());
        engine.review(event("r2", "driveway", Stage::End), 1121, || "b".into());
        take_shots(&mut engine, 1121);
        engine.tick(1121, &me());
        let joined = deliver(&mut engine, 1121);
        assert!(joined[0].title.starts_with("Also on Driveway: "));
        assert_eq!(joined[0].pictures, ["driveway-1121"]);

        end_briefly(&mut engine);
        assert_eq!(engine.awaits_report(), Some("1000-ab"));
        assert!(
            engine.start_send(ME, 1300).is_none(),
            "waits for the report"
        );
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
        assert!(engine.start_send(ME, 1419).is_none());
        let end = deliver(&mut engine, 1420);
        assert_eq!(end.len(), 1);
        assert!(end[0].body.ends_with("The report will be in Ruru."));
        engine.report_ready(&report());
        assert!(engine.start_send(ME, 1430).is_none(), "nothing follows");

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
        engine.tick(1000, &me());
        assert!(!deliver(&mut engine, 1000)[0].body.contains("Nobody else"));
    }

    #[test]
    fn one_failing_gotify_delays_nobody_else() {
        let people = ["kim", "sam"].map(String::from);
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &people);
        let (id, index, first) = engine.start_send("kim", 1000).unwrap();
        engine.sent("kim", &id, index, false, 1000);
        let (_, _, same) = engine.start_send("sam", 1000).unwrap();
        assert_eq!(same.title, first.title);
        engine.sent("sam", &id, index, true, 1000);
        assert!(engine.start_send("sam", 1001).is_none(), "sent once");

        engine.review(event("r2", "garage", Stage::New), 1010, || "b".into());
        take_shots(&mut engine, 1010);
        engine.tick(1060, &people);
        let (_, next, update) = engine.start_send("sam", 1060).unwrap();
        assert_eq!(update.kind, Kind::Update);
        engine.sent("sam", &id, next, true, 1060);
        assert!(engine.holds(&id, "sam"), "it is open");
        let (_, again, _) = engine.start_send("kim", 1060).unwrap();
        assert_eq!(again, index);
        engine.sent("kim", &id, index, true, 1060);
        assert_eq!(engine.start_send("kim", 1060).unwrap().1, next);
    }

    #[test]
    fn messages_waiting_for_someone_removed_are_dropped() {
        let people = ["kim", "sam"].map(String::from);
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &people);
        let (id, index, _) = engine.start_send("kim", 1000).unwrap();
        engine.tick(1001, &people[1..]);
        engine.sent("kim", &id, index, false, 1001);
        engine.tick(1002, &people[1..]);
        assert!(engine.start_send("kim", 9999).is_none());
        assert!(engine.start_send("sam", 1002).is_some());
        engine.tick(1003, &["new".to_string(), "sam".into()]);
        assert!(engine.start_send("new", 1003).is_none());
    }

    #[test]
    fn messages_of_an_older_ruru_are_sent_once() {
        let mut engine = Engine::default();
        engine.review(event("r1", "front_door", Stage::New), 1000, || "a".into());
        take_shots(&mut engine, 1000);
        engine.tick(1000, &me());
        let saved = engine.take_changed().remove(0);
        for (state, settled, goes) in [
            ("Waiting", serde_json::Value::Null, true),
            ("Sending", serde_json::Value::Null, false),
            ("Sent", 1000.into(), false),
        ] {
            let mut old = serde_json::to_value(&saved).unwrap();
            let message = old["messages"][0].as_object_mut().unwrap();
            message.remove("to");
            message.insert("delivery".into(), state.into());
            message.insert("settled".into(), settled);
            message.insert("attempts".into(), 1.into());
            message.insert("retry_at".into(), 1002.into());
            let old: Incident = serde_json::from_value(old).unwrap();
            let mut engine = Engine::resume(vec![old], 1003);
            assert!(engine.open().is_some(), "it carries on");
            engine.tick(1003, &me());
            assert_eq!(engine.start_send(ME, 1003).is_some(), goes, "{state}");
        }
    }
}
