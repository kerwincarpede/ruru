use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};

use serde::{Deserialize, Serialize};

use super::{
    checks::{is_person, is_vehicle},
    incident::{Shot, Still},
};
use crate::{
    frigate::{FrigateError, get},
    settings::valid_camera_name,
};

pub const MAX_STILL: usize = 2 * 1024 * 1024;
const HEIGHT: &str = "720";
const CLOSE_HEIGHT: &str = "360";
const TRACKS: usize = 6;
const MAX_DETECTIONS: usize = 16;
const FRAME_HEIGHT: &str = "1080";
const LESSER: usize = 2;
const POINTS: usize = 6;
const TRACK_REACH: u64 = 60;
const PRESENCE_REACH: u64 = 10 * 60;
const AT_THE_TRIGGER: u64 = 15;
const LIVE_TIMEOUT: Duration = Duration::from_secs(4);
const RECORDED_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Detection,
    Alert,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    New,
    Update,
    End,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewEvent {
    pub id: String,
    pub camera: String,
    pub severity: Severity,
    pub stage: Stage,
    pub objects: Vec<String>,
    pub detections: Vec<String>,
}

impl ReviewEvent {
    pub fn started(&self) -> Option<u64> {
        self.id.split('.').next()?.parse().ok()
    }
}

#[derive(Deserialize)]
struct Wire {
    #[serde(rename = "type")]
    stage: Stage,
    after: Segment,
}

#[derive(Deserialize)]
struct Segment {
    id: String,
    camera: String,
    severity: Severity,
    #[serde(default)]
    data: SegmentData,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct SegmentData {
    objects: Vec<String>,
    detections: Vec<String>,
}

fn valid_review_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && !id.starts_with('.')
}

pub fn parse_review(payload: &[u8]) -> Option<ReviewEvent> {
    let wire: Wire = serde_json::from_slice(payload).ok()?;
    review_event(wire.after, wire.stage)
}

fn review_event(segment: Segment, stage: Stage) -> Option<ReviewEvent> {
    let Segment {
        id,
        camera,
        severity,
        data,
    } = segment;
    if !valid_review_id(&id) || !valid_camera_name(&camera) {
        return None;
    }
    let detections = data
        .detections
        .iter()
        .filter(|id| valid_review_id(id))
        .take(MAX_DETECTIONS)
        .cloned()
        .collect();
    Some(ReviewEvent {
        id,
        camera,
        severity,
        detections,
        stage,
        objects: labels(data),
    })
}

fn labels(data: SegmentData) -> Vec<String> {
    data.objects
        .into_iter()
        .filter(|label| !label.is_empty() && label.len() <= 64)
        .take(16)
        .collect()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Layout {
    pub cameras: Vec<String>,
    pub groups: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub known: Vec<String>,
}

impl Layout {
    pub fn lacks(&self, chosen: &[String]) -> Vec<String> {
        let gone = |name: &&String| !self.known.is_empty() && !self.known.contains(name);
        chosen.iter().filter(gone).cloned().collect()
    }
}

#[derive(Deserialize)]
struct ConfigCamera {
    #[serde(default = "yes")]
    enabled: bool,
}

fn yes() -> bool {
    true
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct ConfigGroup {
    cameras: Members,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Members {
    Many(Vec<String>),
    One(String),
}

impl Default for Members {
    fn default() -> Self {
        Self::Many(Vec::new())
    }
}

#[derive(Deserialize)]
struct Config {
    cameras: BTreeMap<String, ConfigCamera>,
    #[serde(default)]
    camera_groups: Option<BTreeMap<String, ConfigGroup>>,
}

fn parse_layout(text: &str) -> Result<Layout, FrigateError> {
    let config: Config =
        serde_json::from_str(text).map_err(|err| FrigateError::Parse(err.to_string()))?;
    let known = config.cameras.keys().cloned().collect();
    let cameras: Vec<String> = config
        .cameras
        .into_iter()
        .filter(|(name, camera)| camera.enabled && valid_camera_name(name))
        .map(|(name, _)| name)
        .take(crate::settings::MAX_TILES)
        .collect();
    let groups = config
        .camera_groups
        .unwrap_or_default()
        .into_iter()
        .map(|(name, group)| {
            let mut members = match group.cameras {
                Members::Many(members) => members,
                Members::One(member) => vec![member],
            };
            members.retain(|member| cameras.contains(member));
            (name, members)
        })
        .filter(|(_, members)| !members.is_empty())
        .take(64)
        .collect();
    Ok(Layout {
        cameras,
        groups,
        known,
    })
}

pub async fn layout(client: &reqwest::Client, base: &str) -> Result<Layout, FrigateError> {
    parse_layout(&get(client, base, "/api/config").await?)
}

pub async fn review_ended(
    client: &reqwest::Client,
    base: &str,
    review: &str,
) -> Result<bool, FrigateError> {
    match get(client, base, &format!("/api/review/{review}")).await {
        Ok(text) => {
            let value: serde_json::Value =
                serde_json::from_str(&text).map_err(|err| FrigateError::Parse(err.to_string()))?;
            Ok(value.get("end_time").is_some_and(|end| !end.is_null()))
        }
        Err(FrigateError::Status { status: 404, .. }) => Ok(true),
        Err(err) => Err(err),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PastReview {
    pub camera: String,
    pub started: u64,
    pub ended: Option<u64>,
    pub severity: Severity,
    pub objects: Vec<String>,
}

#[derive(Deserialize)]
struct HistoryItem {
    camera: String,
    start_time: f64,
    end_time: Option<f64>,
    severity: Severity,
    #[serde(default)]
    data: SegmentData,
}

const REVIEW_REACH: u64 = 60 * 60;
const GOING_ON_REACH: u64 = 12 * 60 * 60;

fn parse_history(
    text: &str,
    cameras: &[String],
    from: u64,
    to: u64,
) -> Result<Vec<PastReview>, FrigateError> {
    let items: Vec<serde_json::Value> =
        serde_json::from_str(text).map_err(|err| FrigateError::Parse(err.to_string()))?;
    let mut reviews: Vec<PastReview> = items
        .into_iter()
        .filter_map(|item| serde_json::from_value::<HistoryItem>(item).ok())
        .map(|item| PastReview {
            camera: item.camera,
            started: item.start_time as u64,
            ended: item.end_time.map(|end| end as u64),
            severity: item.severity,
            objects: labels(item.data),
        })
        .filter(|review| {
            cameras.contains(&review.camera)
                && review.started <= to
                && review.ended.is_none_or(|end| end >= from)
        })
        .collect();
    reviews.sort_by_key(|review| review.started);
    Ok(reviews)
}

pub async fn history(
    client: &reqwest::Client,
    base: &str,
    cameras: &[String],
    from: u64,
    to: u64,
) -> Result<Vec<PastReview>, FrigateError> {
    let after = from.saturating_sub(REVIEW_REACH);
    let path = format!("/api/review?after={after}&before={}", to + 1);
    parse_history(&get(client, base, &path).await?, cameras, from, to)
}

#[derive(Deserialize)]
struct Span {
    camera: String,
    start_time: f64,
    end_time: Option<f64>,
}

fn parse_going_on(text: &str, now: u64) -> Result<Vec<ReviewEvent>, FrigateError> {
    let items: Vec<serde_json::Value> =
        serde_json::from_str(text).map_err(|err| FrigateError::Parse(err.to_string()))?;
    let mut newest: BTreeMap<String, (Span, serde_json::Value)> = BTreeMap::new();
    for item in items {
        let Ok(span) = Span::deserialize(&item) else {
            continue;
        };
        let later = newest
            .get(&span.camera)
            .is_none_or(|(other, _)| span.start_time > other.start_time);
        if later {
            newest.insert(span.camera.clone(), (span, item));
        }
    }
    let oldest = now.saturating_sub(GOING_ON_REACH) as f64;
    Ok(newest
        .into_values()
        .filter(|(span, _)| span.end_time.is_none() && span.start_time >= oldest)
        .filter_map(|(_, item)| review_event(Segment::deserialize(item).ok()?, Stage::Update))
        .collect())
}

pub async fn going_on(
    client: &reqwest::Client,
    base: &str,
    now: u64,
) -> Result<Vec<ReviewEvent>, FrigateError> {
    let path = format!("/api/review?after={}", now.saturating_sub(GOING_ON_REACH));
    parse_going_on(&get(client, base, &path).await?, now)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub at: u64,
    pub x: u8,
    pub y: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub camera: String,
    pub object: String,
    pub started: u64,
    pub ended: Option<u64>,
    pub zones: Vec<String>,
    pub path: Vec<Point>,
    pub best: u64,
    pub alert: bool,
    #[serde(default)]
    pub closeup: Option<Still>,
}

impl Track {
    pub fn is_near(&self, triggers: &[u64]) -> bool {
        let matters = self.alert || is_person(&self.object) || is_vehicle(&self.object);
        matters && self.away(triggers) <= AT_THE_TRIGGER
    }

    fn away(&self, triggers: &[u64]) -> u64 {
        let ended = self.ended.unwrap_or(u64::MAX);
        triggers
            .iter()
            .map(|at| {
                self.started
                    .saturating_sub(*at)
                    .max(at.saturating_sub(ended))
            })
            .min()
            .unwrap_or(u64::MAX)
    }

    pub fn points(&self) -> Vec<Point> {
        let last = self.path.len().saturating_sub(1);
        let count = self.path.len().min(POINTS);
        let mut points: Vec<Point> = (0..count)
            .map(|step| self.path[step * last / (count - 1).max(1)])
            .collect();
        points.dedup();
        points
    }

    pub fn moments(&self) -> Vec<u64> {
        let last = self.path.len().saturating_sub(1);
        let along = [last / 6, last - last / 6, last / 2];
        let mut moments = vec![self.best];
        for at in along
            .iter()
            .filter_map(|index| self.path.get(*index))
            .map(|point| point.at)
        {
            if moments.iter().all(|other| other.abs_diff(at) >= 3) {
                moments.push(at);
            }
        }
        moments
    }
}

#[derive(Deserialize)]
struct TrackItem {
    id: String,
    camera: String,
    label: String,
    start_time: f64,
    end_time: Option<f64>,
    #[serde(default)]
    zones: Vec<String>,
    #[serde(default)]
    data: TrackData,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct TrackData {
    path_data: Option<Vec<((f32, f32), f64)>>,
    snapshot_frame_time: Option<f64>,
    max_severity: Option<Severity>,
}

fn percent(part: f32) -> u8 {
    (part.clamp(0.0, 1.0) * 100.0).round() as u8
}

fn parse_tracks(
    text: &str,
    cameras: &[String],
    from: u64,
    to: u64,
    triggers: &[u64],
) -> Result<Vec<Track>, FrigateError> {
    let items: Vec<serde_json::Value> =
        serde_json::from_str(text).map_err(|err| FrigateError::Parse(err.to_string()))?;
    let mut tracks: Vec<Track> = items
        .into_iter()
        .filter_map(|item| serde_json::from_value::<TrackItem>(item).ok())
        .filter(|item| {
            valid_review_id(&item.id)
                && cameras.contains(&item.camera)
                && !item.label.is_empty()
                && item.label.len() <= 64
        })
        .map(|item| Track {
            path: item
                .data
                .path_data
                .unwrap_or_default()
                .into_iter()
                .map(|((x, y), at)| Point {
                    at: at as u64,
                    x: percent(x),
                    y: percent(y),
                })
                .collect(),
            best: item.data.snapshot_frame_time.unwrap_or(item.start_time) as u64,
            alert: item.data.max_severity == Some(Severity::Alert),
            id: item.id,
            camera: item.camera,
            object: item.label,
            started: item.start_time as u64,
            ended: item.end_time.map(|end| end as u64),
            zones: item
                .zones
                .into_iter()
                .filter(|zone| zone.len() <= 64)
                .take(8)
                .collect(),
            closeup: None,
        })
        .filter(|track| track.started <= to && track.ended.is_none_or(|end| end >= from))
        .collect();
    tracks.sort_by_key(|track| {
        (
            !track.is_near(triggers),
            !track.alert,
            !is_person(&track.object),
            track.away(triggers),
            track.started,
        )
    });
    if tracks.iter().any(|track| track.alert) {
        let mut lesser = 0;
        tracks.retain(|track| {
            lesser += usize::from(!track.alert && !track.is_near(triggers));
            track.alert || track.is_near(triggers) || lesser <= LESSER
        });
    }
    tracks.truncate(TRACKS);
    tracks.sort_by_key(|track| track.started);
    Ok(tracks)
}

pub async fn tracks(
    client: &reqwest::Client,
    base: &str,
    cameras: &[String],
    from: u64,
    to: u64,
    triggers: &[u64],
) -> Result<Vec<Track>, FrigateError> {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("cameras", &cameras.join(","))
        .append_pair("after", &from.saturating_sub(TRACK_REACH).to_string())
        .append_pair("before", &(to + 1).to_string())
        .append_pair("include_thumbnails", "0")
        .append_pair("limit", "60")
        .finish();
    let path = format!("/api/events?{query}");
    let found = get(client, base, &path).await?;
    parse_tracks(&found, cameras, from, to, triggers)
}

impl TrackItem {
    fn is_in(&self, alert: &ReviewEvent, since: u64, detections: bool) -> bool {
        let own = alert.detections.contains(&self.id);
        let counts = match self.data.max_severity {
            Some(Severity::Alert) => true,
            Some(Severity::Detection) => detections,
            None => own,
        };
        let path = self.data.path_data.iter().flatten();
        let moved = path.map(|(_, at)| *at).fold(self.start_time, f64::max);
        let joined = own || self.start_time as u64 >= alert.started().unwrap_or_default();
        let stays = is_person(&self.label) || self.data.max_severity.is_none();
        self.camera == alert.camera
            && (self.end_time.is_none() || self.start_time as u64 >= since)
            && counts
            && (moved as u64 >= since || (joined && stays))
    }
}

#[derive(Deserialize)]
struct Known {
    id: String,
}

async fn events(
    client: &reqwest::Client,
    base: &str,
    cameras: &[&str],
    wanted: (&str, &str),
) -> Result<Vec<TrackItem>, FrigateError> {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("cameras", &cameras.join(","))
        .append_pair(wanted.0, wanted.1)
        .append_pair("include_thumbnails", "0")
        .append_pair("limit", "500")
        .finish();
    let found = get(client, base, &format!("/api/events?{query}")).await?;
    let found: Vec<serde_json::Value> =
        serde_json::from_str(&found).map_err(|err| FrigateError::Parse(err.to_string()))?;
    let found = found.into_iter();
    Ok(found
        .filter_map(|item| serde_json::from_value(item).ok())
        .collect())
}

async fn all_known(
    client: &reqwest::Client,
    base: &str,
    ids: &[String],
) -> Result<bool, FrigateError> {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("ids", &ids.join(","))
        .finish();
    let known = get(client, base, &format!("/api/event_ids?{query}")).await?;
    let known: Vec<Known> =
        serde_json::from_str(&known).map_err(|err| FrigateError::Parse(err.to_string()))?;
    Ok(ids.iter().all(|id| known.iter().any(|one| one.id == *id)))
}

pub async fn left(
    client: &reqwest::Client,
    base: &str,
    going_on: &[ReviewEvent],
    since: u64,
    detections: bool,
) -> (BTreeSet<String>, Option<FrigateError>) {
    let earlier = |alert: &&ReviewEvent| alert.started().is_some_and(|began| began < since);
    let earlier: Vec<&ReviewEvent> = going_on.iter().filter(earlier).collect();
    let (mut left, mut failed) = (BTreeSet::new(), None);
    if earlier.is_empty() {
        return (left, failed);
    }
    let cameras: Vec<&str> = earlier.iter().map(|alert| alert.camera.as_str()).collect();
    let mut tracked = Vec::new();
    let after = since.saturating_sub(1).to_string();
    for wanted in [("in_progress", "1"), ("after", &after)] {
        match events(client, base, &cameras, wanted).await {
            Ok(found) => tracked.extend(found),
            Err(err) => failed = Some(err),
        }
    }
    let is_unsure = failed.is_some();
    for alert in earlier {
        let occupied = |item: &TrackItem| item.is_in(alert, since, detections);
        if alert.detections.is_empty() || tracked.iter().any(occupied) {
            continue;
        }
        let gone = if is_unsure {
            true
        } else {
            let known = all_known(client, base, &alert.detections).await;
            known.unwrap_or_else(|err| {
                failed = Some(err);
                true
            })
        };
        if gone {
            left.insert(alert.id.clone());
        }
    }
    (left, failed)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Recorded {
    pub from: f64,
    pub to: f64,
    pub bytes: u64,
}

#[derive(Deserialize)]
struct ApiSegment {
    start_time: f64,
    end_time: f64,
    #[serde(default)]
    segment_size: Option<f64>,
}

pub async fn segments(
    client: &reqwest::Client,
    base: &str,
    camera: &str,
    from: f64,
    to: f64,
) -> Result<Vec<Recorded>, FrigateError> {
    let query = format!("after={from}&before={to}");
    let camera: String = url::form_urlencoded::byte_serialize(camera.as_bytes()).collect();
    let path = format!("/api/{camera}/recordings?{query}");
    let found: Vec<ApiSegment> = serde_json::from_str(&get(client, base, &path).await?)
        .map_err(|err| FrigateError::Parse(err.to_string()))?;
    let mut segments: Vec<Recorded> = found
        .into_iter()
        .filter(|one| one.start_time < one.end_time)
        .map(|one| Recorded {
            from: one.start_time,
            to: one.end_time,
            bytes: (one.segment_size.unwrap_or_default() * 1024.0 * 1024.0) as u64,
        })
        .collect();
    segments.sort_by(|a, b| a.from.total_cmp(&b.from));
    Ok(segments)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Presence {
    pub camera: String,
    pub from: f64,
    pub to: Option<f64>,
}

#[derive(Deserialize)]
struct ApiPresence {
    camera: String,
    start_time: f64,
    end_time: Option<f64>,
}

pub async fn presences(
    client: &reqwest::Client,
    base: &str,
    cameras: &[String],
    from: u64,
    to: u64,
) -> Result<Vec<Presence>, FrigateError> {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("cameras", &cameras.join(","))
        .append_pair("after", &from.saturating_sub(PRESENCE_REACH).to_string())
        .append_pair("before", &(to + 1).to_string())
        .append_pair("include_thumbnails", "0")
        .append_pair("limit", "500")
        .finish();
    let path = format!("/api/events?{query}");
    let found: Vec<ApiPresence> = serde_json::from_str(&get(client, base, &path).await?)
        .map_err(|err| FrigateError::Parse(err.to_string()))?;
    let found = found.into_iter().map(|one| Presence {
        camera: one.camera,
        from: one.start_time,
        to: one.end_time,
    });
    Ok(found.collect())
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Detection {
    pub label: String,
    pub started: f64,
    pub ended: bool,
    pub score: Option<f64>,
    pub zones: Vec<String>,
    pub area: Option<Area>,
    pub path: Vec<Point>,
    pub last: Option<(f32, f32)>,
}

#[derive(Deserialize)]
struct DetectionItem {
    label: String,
    start_time: f64,
    end_time: Option<f64>,
    #[serde(default)]
    zones: Vec<String>,
    #[serde(default)]
    data: DetectionData,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct DetectionData {
    #[serde(rename = "box")]
    area: Option<(f32, f32, f32, f32)>,
    score: Option<f64>,
    top_score: Option<f64>,
    path_data: Option<Vec<((f32, f32), f64)>>,
}

fn parse_detection(text: &str) -> Option<Detection> {
    let item: DetectionItem = serde_json::from_str(text).ok()?;
    let part = |value: f32| (0.0..=1.0).contains(&value);
    let path = item.data.path_data.unwrap_or_default();
    Some(Detection {
        label: item.label.chars().take(64).collect(),
        started: item.start_time,
        ended: item.end_time.is_some(),
        score: item.data.top_score.or(item.data.score),
        zones: item
            .zones
            .into_iter()
            .filter(|zone| zone.len() <= 64)
            .take(8)
            .collect(),
        area: item
            .data
            .area
            .filter(|(x, y, w, h)| part(*x) && part(*y) && part(*w) && part(*h))
            .filter(|(_, _, w, h)| *w > 0.0 && *h > 0.0)
            .map(|(x, y, w, h)| Area { x, y, w, h }),
        last: path
            .last()
            .map(|(at, _)| *at)
            .filter(|(x, y)| part(*x) && part(*y)),
        path: path
            .into_iter()
            .map(|((x, y), at)| Point {
                at: at as u64,
                x: percent(x),
                y: percent(y),
            })
            .collect(),
    })
}

pub async fn detection(client: &reqwest::Client, base: &str, id: &str) -> Option<Detection> {
    let text = get(client, base, &format!("/api/events/{id}")).await.ok()?;
    parse_detection(&text)
}

pub async fn frame(
    client: &reqwest::Client,
    base: &str,
    camera: &str,
    at: Option<u64>,
) -> Result<Vec<u8>, StillError> {
    let shot = at.map_or_else(|| Shot::live(camera), |at| Shot::recorded(camera, at));
    fetch(client, frame_url(base, &shot), &shot).await
}

fn frame_url(base: &str, shot: &Shot) -> Result<url::Url, String> {
    let mut url = still_url(base, shot)?;
    if shot.at.is_none() {
        url.set_query(None);
    } else {
        url.query_pairs_mut()
            .clear()
            .append_pair("height", FRAME_HEIGHT);
    }
    Ok(url)
}

#[derive(Debug, PartialEq, Eq)]
pub struct StillError {
    pub unreachable: bool,
    pub message: String,
}

fn still_url(base: &str, shot: &Shot) -> Result<url::Url, String> {
    let mut url = url::Url::parse(base).map_err(|err| err.to_string())?;
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|()| "Frigate's address cannot be used.".to_string())?;
        path.pop_if_empty().push("api");
        match (&shot.closeup, shot.at) {
            (Some(track), _) => path.push("events").push(track).push("snapshot.jpg"),
            (None, None) => path.push(&shot.camera).push("latest.jpg"),
            (None, Some(at)) => path
                .push(&shot.camera)
                .push("recordings")
                .push(&at.to_string())
                .push("snapshot.jpg"),
        };
    }
    if shot.closeup.is_some() {
        url.query_pairs_mut()
            .append_pair("crop", "1")
            .append_pair("bbox", "0")
            .append_pair("timestamp", "0")
            .append_pair("height", CLOSE_HEIGHT)
            .append_pair("h", CLOSE_HEIGHT);
        return Ok(url);
    }
    url.query_pairs_mut()
        .append_pair("height", HEIGHT)
        .append_pair("h", HEIGHT);
    Ok(url)
}

pub async fn still(
    client: &reqwest::Client,
    base: &str,
    shot: &Shot,
) -> Result<Vec<u8>, StillError> {
    fetch(client, still_url(base, shot), shot).await
}

async fn fetch(
    client: &reqwest::Client,
    url: Result<url::Url, String>,
    shot: &Shot,
) -> Result<Vec<u8>, StillError> {
    let failed = |message: String| StillError {
        unreachable: false,
        message: format!("No still from {}: {message}", shot.camera),
    };
    let lost = |err: reqwest::Error| StillError {
        unreachable: err.is_connect() || err.is_timeout(),
        message: format!("No still from {}: {err}", shot.camera),
    };
    let mut response = client
        .get(url.map_err(failed)?)
        .timeout(if shot.at.is_none() {
            LIVE_TIMEOUT
        } else {
            RECORDED_TIMEOUT
        })
        .send()
        .await
        .map_err(lost)?;
    if !response.status().is_success() {
        return Err(failed(format!(
            "Frigate answered with HTTP {}.",
            response.status().as_u16()
        )));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(lost)? {
        if bytes.len() + chunk.len() > MAX_STILL {
            return Err(failed("the picture is too large.".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err(failed("the answer was not a JPEG.".into()));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_still_goes_on_is_taken_from_either_frigate() {
        let item = |id: &str, camera: &str, start: f64, end: serde_json::Value| {
            serde_json::json!({
                "id": id, "camera": camera, "start_time": start, "end_time": end,
                "severity": "alert", "thumb_path": "/media/x.webp", "has_been_reviewed": 0,
                "data": {
                    "detections": ["1.5-a"], "objects": ["person"], "sub_labels": [],
                    "zones": [], "audio": [],
                },
            })
        };
        let now = 100_000;
        let open = serde_json::Value::Null;
        let old = item("9000.5-a", "gate", 99_000.5, open.clone());
        let mut new = item("9500.5-b", "yard", 99_500.5, open.clone());
        new["severity"] = "detection".into();
        new["has_been_reviewed"] = false.into();
        new["data"]["verified_objects"] = serde_json::json!(["person-verified"]);
        new["data"]["thumb_time"] = open.clone();
        new["data"]["metadata"] = open.clone();
        let text = serde_json::json!([
            new,
            old,
            item("8.0-c", "door", 99_800.0, 99_900.0.into()),
            item("7.0-d", "door", 99_000.0, open.clone()),
            item("6.0-e", "shed", 50_000.0, open),
            { "id": "odd" },
        ])
        .to_string();
        let found = parse_going_on(&text, now).unwrap();
        let cameras: Vec<_> = found.iter().map(|event| event.camera.as_str()).collect();
        assert_eq!(
            cameras,
            ["gate", "yard"],
            "not closed, replaced or forgotten"
        );
        assert_eq!(found[0].objects, ["person"]);
        assert_eq!(found[0].detections, ["1.5-a"]);
        assert_eq!(found[1].severity, Severity::Detection);
        assert!(found.iter().all(|event| event.stage == Stage::Update));
        assert!(parse_going_on("{}", now).is_err());
    }

    fn shot(at: Option<u64>) -> Shot {
        serde_json::from_value(serde_json::json!({
            "camera": "front door", "at": at, "tries": 0
        }))
        .unwrap()
    }

    #[test]
    fn reviews_are_read_and_other_messages_ignored() {
        let review = |kind: &str, camera: &str| {
            serde_json::json!({
                "type": kind,
                "before": {},
                "after": {
                    "id": "1718987129.308396-fqk5ka",
                    "camera": camera,
                    "start_time": 1718987129.3,
                    "end_time": null,
                    "severity": "alert",
                    "data": { "objects": ["person", "car"], "zones": [], "detections": ["1.a", "../x"] }
                }
            })
            .to_string()
        };
        let event = parse_review(review("new", "front_door").as_bytes()).unwrap();
        assert_eq!(event.camera, "front_door");
        assert_eq!(event.started(), Some(1_718_987_129));
        assert_eq!(event.severity, Severity::Alert);
        assert_eq!(event.stage, Stage::New);
        assert_eq!(event.objects, ["person", "car"]);
        assert_eq!(event.detections, ["1.a"]);
        assert!(parse_review(review("genai", "front_door").as_bytes()).is_none());
        assert!(parse_review(review("new", "").as_bytes()).is_none());
        assert!(parse_review(b"{").is_none());
        assert!(!valid_review_id("../config"));
        assert!(!valid_review_id("a/b"));
    }

    #[test]
    fn history_keeps_reviews_that_touch_the_period_on_the_chosen_cameras() {
        let item = |camera: &str, start: f64, end: Option<f64>, severity: &str| {
            serde_json::json!({
                "id": "x", "camera": camera, "start_time": start, "end_time": end,
                "severity": severity, "data": { "objects": ["person"] },
            })
        };
        let text = serde_json::json!([
            item("yard", 1500.5, None, "alert"),
            item("yard", 900.0, Some(1010.0), "detection"),
            item("yard", 900.0, Some(990.0), "alert"),
            item("garage", 1500.0, None, "alert"),
            item("yard", 2001.0, None, "alert"),
            item("yard", 1500.0, None, "new kind"),
        ])
        .to_string();
        let found = parse_history(&text, &["yard".into()], 1000, 2000).unwrap();
        let times: Vec<_> = found.iter().map(|review| review.started).collect();
        assert_eq!(times, [900, 1500]);
        assert_eq!(found[1].objects, ["person"]);
        assert!(parse_history("{}", &[], 0, 1).is_err());
    }

    #[test]
    fn layouts_keep_enabled_cameras_and_groups_that_have_some() {
        let layout = parse_layout(
            r#"{"cameras":{"yard":{"enabled":true},"old":{"enabled":false},"front_door":{}},
                "camera_groups":{"Front":{"cameras":["front_door","birdseye"],"order":1},
                                 "Solo":{"cameras":"yard"},"None":{"cameras":["old"]}}}"#,
        )
        .unwrap();
        assert_eq!(layout.cameras, ["front_door", "yard"]);
        assert_eq!(layout.known, ["front_door", "old", "yard"]);
        assert_eq!(layout.groups.len(), 2);
        assert_eq!(layout.groups["Front"], ["front_door"]);
        assert_eq!(layout.groups["Solo"], ["yard"]);
        assert!(parse_layout("[]").is_err());
    }

    #[test]
    fn stills_are_live_or_from_recordings_and_720_high() {
        assert_eq!(
            still_url("http://f:5000", &shot(None)).unwrap().as_str(),
            "http://f:5000/api/front%20door/latest.jpg?height=720&h=720"
        );
        assert_eq!(
            still_url("http://f:5000/frigate", &shot(Some(1700)))
                .unwrap()
                .as_str(),
            "http://f:5000/frigate/api/front%20door/recordings/1700/snapshot.jpg?height=720&h=720"
        );
    }

    #[test]
    fn tracked_objects_give_their_path_and_best_moment() {
        let item = |id: &str, camera: &str, start: f64, severity: Option<&str>| {
            serde_json::json!({
                "id": id, "camera": camera, "label": "person", "zones": ["drive"],
                "start_time": start, "end_time": start + 20.0,
                "data": {
                    "max_severity": severity, "snapshot_frame_time": start + 5.5,
                    "path_data": [[[0.1234, 1.2], start], [[0.5, 0.5], start + 12.0]],
                },
            })
        };
        let mut items = vec![
            item("9.a", "yard", 1010.2, Some("alert")),
            item("../x", "yard", 1010.0, Some("alert")),
            item("7.a", "street", 1010.0, Some("alert")),
            item("8.a", "yard", 900.0, Some("alert")),
            serde_json::json!({ "id": "broken" }),
        ];
        items.extend((0..4).map(|at| item(&format!("1.{at}"), "yard", 1000.0, None)));
        let text = serde_json::Value::from(items).to_string();
        let tracks = parse_tracks(&text, &["yard".into()], 1000, 1100, &[]).unwrap();
        assert_eq!(tracks.len(), 3, "one alert and two others");
        let alert = &tracks[2];
        assert_eq!((alert.id.as_str(), alert.best), ("9.a", 1015));
        let at = |at, x, y| Point { at, x, y };
        assert_eq!(alert.points(), [at(1010, 12, 100), at(1022, 50, 50)]);
        assert_eq!(alert.moments(), [1015, 1010, 1022]);
        assert!(parse_tracks("{}", &[], 0, 1, &[]).is_err());
    }

    #[test]
    fn who_was_there_at_the_trigger_is_kept_over_who_came_first() {
        let trigger = 10_000;
        let item = |id: &str, camera: &str, label: &str, start: u64, end: u64, alert: bool| {
            serde_json::json!({
                "id": id, "camera": camera, "label": label, "start_time": start,
                "end_time": end,
                "data": { "max_severity": alert.then_some("alert") },
            })
        };
        let mut items: Vec<_> = (0..8)
            .map(|n| {
                let start = trigger - 600 + n * 50;
                item(
                    &format!("{n}.a"),
                    "yard",
                    "person",
                    start,
                    start + 100,
                    true,
                )
            })
            .collect();
        items.push(item("gate.a", "gate", "person", 9982, 10_006, false));
        items.push(item("dog.a", "gate", "dog", 9990, 10_004, false));
        let text = serde_json::Value::from(items).to_string();
        let cameras = ["yard".into(), "gate".into()];
        let ids = |triggers: &[u64]| -> Vec<String> {
            let found = parse_tracks(&text, &cameras, 9400, 10_100, triggers).unwrap();
            found.into_iter().map(|track| track.id).collect()
        };
        assert_eq!(
            ids(&[trigger]),
            ["3.a", "4.a", "5.a", "6.a", "7.a", "gate.a"]
        );
        assert_eq!(ids(&[]), ["0.a", "1.a", "2.a", "3.a", "4.a", "5.a"]);
    }

    #[test]
    fn a_detection_gives_its_place_and_path() {
        let text = serde_json::json!({
            "label": "person", "start_time": 1000.5, "end_time": null, "zones": ["drive"],
            "data": { "box": [0.4, 0.2, 0.1, 0.3], "top_score": 0.8,
                      "path_data": [[[0.45, 0.5], 1000.5], [[0.6, 0.7], 1002.0]] },
        });
        let found = parse_detection(&text.to_string()).unwrap();
        assert!(!found.ended && found.last == Some((0.6, 0.7)));
        assert_eq!(found.area.map(|area| area.h), Some(0.3));
        let odd = text.to_string().replace("0.4,", "4.0,");
        assert_eq!(parse_detection(&odd).unwrap().area, None);
        assert_eq!(
            frame_url("http://f", &shot(None)).unwrap().as_str(),
            "http://f/api/front%20door/latest.jpg"
        );
        assert_eq!(
            frame_url("http://f", &shot(Some(9))).unwrap().as_str(),
            "http://f/api/front%20door/recordings/9/snapshot.jpg?height=1080"
        );
    }

    #[test]
    fn a_close_up_comes_from_the_tracked_object() {
        let track = crate::security::report::tests::track("9.a-b", "yard", 1000, 1010);
        let url = still_url("http://f:5000/base", &Shot::closeup(&track)).unwrap();
        assert!(
            url.as_str()
                .starts_with("http://f:5000/base/api/events/9.a-b/snapshot.jpg?crop=1")
        );
        assert!(url.query().unwrap().contains("bbox=0"));
    }
}
