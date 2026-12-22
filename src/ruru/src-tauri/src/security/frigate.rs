//! What the security agent reads from Frigate: reviews from MQTT, and
//! cameras, groups and stills over HTTP. Never clips.

use std::{collections::BTreeMap, time::Duration};

use serde::{Deserialize, Serialize};

use super::incident::Shot;
use crate::{
    frigate::{FrigateError, get},
    settings::valid_camera_name,
};

/// The largest still Ruru keeps or sends.
pub const MAX_STILL: usize = 2 * 1024 * 1024;
/// How high stills are, in pixels.
const HEIGHT: &str = "720";
/// A live still has to make the first alert; a recorded one makes Frigate
/// decode a recording.
const LIVE_TIMEOUT: Duration = Duration::from_secs(4);
const RECORDED_TIMEOUT: Duration = Duration::from_secs(15);

/// How serious Frigate thinks a review is.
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

/// One message on Frigate's `reviews` topic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewEvent {
    pub id: String,
    pub camera: String,
    pub severity: Severity,
    pub stage: Stage,
    pub objects: Vec<String>,
}

impl ReviewEvent {
    /// When it began, in Unix seconds, which Frigate puts in its id.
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
}

/// Whether Frigate could have made `id`, so it can go in an address.
fn valid_review_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && !id.starts_with('.')
}

/// Reads a review message. Kinds Ruru does not follow give `None`.
pub fn parse_review(payload: &[u8]) -> Option<ReviewEvent> {
    let wire: Wire = serde_json::from_slice(payload).ok()?;
    let Segment {
        id,
        camera,
        severity,
        data,
    } = wire.after;
    if !valid_review_id(&id) || !valid_camera_name(&camera) {
        return None;
    }
    Some(ReviewEvent {
        id,
        camera,
        severity,
        stage: wire.stage,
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

/// Frigate's cameras and camera groups.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Layout {
    /// The enabled cameras, by name.
    pub cameras: Vec<String>,
    pub groups: BTreeMap<String, Vec<String>>,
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

/// Frigate lets a group with one camera name it as a plain string.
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
            // Birdseye and disabled cameras have no stills of their own.
            members.retain(|member| cameras.contains(member));
            (name, members)
        })
        .filter(|(_, members)| !members.is_empty())
        .take(64)
        .collect();
    Ok(Layout { cameras, groups })
}

/// The cameras and groups of the Frigate server at `base`.
pub async fn layout(client: &reqwest::Client, base: &str) -> Result<Layout, FrigateError> {
    parse_layout(&get(client, base, "/api/config").await?)
}

/// Whether Frigate has closed `review`. One it no longer knows is closed.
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

/// A review from Frigate's history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PastReview {
    pub camera: String,
    pub started: u64,
    /// `None` while it goes on.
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

/// How long before a period a review may have started and still reach into
/// it, in seconds.
const REVIEW_REACH: u64 = 60 * 60;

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
        // A kind Ruru does not know is left out, not the whole history.
        .filter_map(|item| serde_json::from_value::<HistoryItem>(item).ok())
        .map(|item| PastReview {
            camera: item.camera,
            // Casting clamps what is out of range.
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

/// The reviews of `cameras` that touch the time between `from` and `to`,
/// oldest first.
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

/// Why a still could not be had.
#[derive(Debug, PartialEq, Eq)]
pub struct StillError {
    /// Frigate did not answer at all.
    pub unreachable: bool,
    pub message: String,
}

fn still_url(base: &str, shot: &Shot) -> Result<url::Url, String> {
    let mut url = url::Url::parse(base).map_err(|err| err.to_string())?;
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|()| "Frigate's address cannot be used.".to_string())?;
        path.pop_if_empty().push("api").push(&shot.camera);
        match shot.at {
            None => path.push("latest.jpg"),
            Some(at) => path
                .push("recordings")
                .push(&at.to_string())
                .push("snapshot.jpg"),
        };
    }
    url.query_pairs_mut()
        .append_pair("height", HEIGHT)
        // Frigate before 0.14 calls it `h`.
        .append_pair("h", HEIGHT);
    Ok(url)
}

/// One still, as JPEG.
pub async fn still(
    client: &reqwest::Client,
    base: &str,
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
        .get(still_url(base, shot).map_err(failed)?)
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
                    "data": { "objects": ["person", "car"], "zones": [] }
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
}
