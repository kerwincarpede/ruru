use std::{fs, time::Duration};

use futures_util::future::join_all;
use serde_json::{Value, json};
use tokio::time::{Instant, sleep, sleep_until, timeout};

use super::{
    checks::{Check, Package, RECENT, Subject, is_person, is_vehicle},
    config::Files,
    frigate::{self, Area, Detection},
    incident::Still,
    now, shrink,
    store::Store,
};

const FRAMES: u32 = 8;
const APART: Duration = Duration::from_millis(500);
const AFTER: usize = 2;
const WHOLE: u32 = 480;
const CLOSE: u32 = 448;
const EARLIER_WAIT: Duration = Duration::from_secs(4);
const TRIES: usize = 6;
const SCAN_GAP: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Default)]
pub struct Seen {
    pub started: u64,
    pub moments: Vec<u64>,
    pub detections: Vec<String>,
}

pub struct Taker {
    pub http: reqwest::Client,
    pub base: Option<String>,
    pub files: Files,
    pub since: Option<u64>,
    pub before: u64,
}

struct Taken {
    camera: String,
    at: u64,
    jpeg: Vec<u8>,
    close: bool,
}

fn whole(camera: &str, at: u64, jpeg: Vec<u8>) -> Taken {
    Taken {
        camera: camera.into(),
        at,
        jpeg: shrink::to_height(jpeg, WHOLE),
        close: false,
    }
}

fn close(camera: &str, at: u64, jpeg: &[u8], area: Area) -> Option<Taken> {
    Some(Taken {
        camera: camera.into(),
        at,
        jpeg: shrink::closeup(jpeg, area, CLOSE)?,
        close: true,
    })
}

fn described(detection: &Detection) -> Value {
    let points = detection.path.len();
    let step = points.div_ceil(8).max(1);
    let part = |value: f32| (value * 100.0).round();
    json!({
        "object": detection.label,
        "score": detection.score.map(|score| (score * 100.0).round()),
        "zones": detection.zones,
        "still_going_on": !detection.ended,
        "place_in_percent_of_the_view": detection.area.map(|area| json!({
            "left": part(area.x), "top": part(area.y),
            "width": part(area.w), "height": part(area.h),
        })),
        "path_in_percent_of_the_view": detection.path.iter().step_by(step).map(|point| json!({
            "at": super::assess::local(point.at, "%H:%M:%S"),
            "x": point.x, "y": point.y,
        })).collect::<Vec<_>>(),
    })
}

fn main_one(found: &[Detection], first: bool) -> Option<Area> {
    let rank = |detection: &&Detection| {
        let kind = if is_person(&detection.label) {
            0
        } else if is_vehicle(&detection.label) {
            1
        } else {
            2
        };
        let newest = if first { 0.0 } else { -detection.started };
        (detection.ended && !first, kind, newest, detection.started)
    };
    let main = found
        .iter()
        .filter(|detection| detection.area.is_some())
        .min_by(|a, b| {
            rank(a)
                .partial_cmp(&rank(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        })?;
    let area = main.area?;
    match main.last {
        Some((x, y)) if !first => Some(Area {
            x: x - area.w / 2.0,
            y: y - area.h,
            ..area
        }),
        _ => Some(area),
    }
}

impl Taker {
    async fn frame(&self, camera: &str, at: Option<u64>) -> Option<(u64, Vec<u8>)> {
        let base = self.base.as_deref()?;
        let asked = at.unwrap_or_else(now);
        match frigate::frame(&self.http, base, camera, at).await {
            Ok(jpeg) => Some((asked, jpeg)),
            Err(err) => {
                if at.is_none() {
                    eprintln!("Ruru security agent: {}", err.message);
                }
                None
            }
        }
    }

    async fn earlier(&self, camera: &str, started: u64) -> Option<(u64, Vec<u8>)> {
        if self.before == 0 {
            return None;
        }
        self.recorded(camera, started.saturating_sub(self.before))
            .await
    }

    async fn recorded(&self, camera: &str, at: u64) -> Option<(u64, Vec<u8>)> {
        if self.since.is_some_and(|since| at <= since) || now() >= at + RECENT {
            return None;
        }
        timeout(EARLIER_WAIT, self.frame(camera, Some(at)))
            .await
            .ok()
            .flatten()
    }

    async fn found(&self, ids: &[String]) -> Vec<Detection> {
        let Some(base) = self.base.as_deref() else {
            return Vec::new();
        };
        for attempt in 0..TRIES {
            if ids.is_empty() {
                break;
            }
            if attempt > 0 {
                sleep(APART).await;
            }
            let asked = ids
                .iter()
                .rev()
                .take(4)
                .map(|id| frigate::detection(&self.http, base, id));
            let found: Vec<_> = join_all(asked).await.into_iter().flatten().collect();
            if found.iter().any(|detection| detection.area.is_some()) {
                return found;
            }
        }
        Vec::new()
    }

    async fn placed(&self, ids: &[String]) -> Vec<Detection> {
        timeout(EARLIER_WAIT, self.found(ids))
            .await
            .unwrap_or_default()
    }

    async fn camera(&self, camera: &str, seen: Seen, first: bool) -> (Vec<Taken>, Vec<Value>) {
        let begun = Instant::now();
        let frames = join_all((0..FRAMES).map(|step| async move {
            sleep_until(begun + APART * step).await;
            self.frame(camera, None).await
        }));
        let before = self.earlier(camera, seen.started);
        let moments = join_all(seen.moments.iter().map(|at| self.recorded(camera, *at)));
        let (frames, before, moments, found) =
            tokio::join!(frames, before, moments, self.placed(&seen.detections));
        let before = before.into_iter().chain(moments.into_iter().flatten());
        let before = before.collect();
        let details = found.iter().map(described).collect();
        let area = main_one(&found, first);
        let camera = camera.to_string();
        let pictures =
            tauri::async_runtime::spawn_blocking(move || pack(&camera, before, frames, area))
                .await
                .unwrap_or_default();
        (pictures, details)
    }

    async fn scan(&self, cameras: &[String]) -> Vec<Taken> {
        let looks = cameras.iter().map(|camera| async move {
            let later = async {
                sleep(SCAN_GAP).await;
                self.frame(camera, None).await
            };
            let (here, later) = tokio::join!(self.frame(camera, None), later);
            [here, later]
                .into_iter()
                .flatten()
                .map(|(at, jpeg)| (camera.clone(), at, jpeg))
                .collect::<Vec<_>>()
        });
        let found = join_all(looks).await;
        tauri::async_runtime::spawn_blocking(move || {
            found
                .into_iter()
                .flatten()
                .map(|(camera, at, jpeg)| whole(&camera, at, jpeg))
                .collect()
        })
        .await
        .unwrap_or_default()
    }

    pub async fn take(
        &self,
        check: &Check,
        seen: Seen,
        earlier: Vec<Still>,
        evidence: impl FnOnce(Vec<Value>) -> String,
    ) -> Result<Package, String> {
        let (taken, details) = match &check.subject {
            Subject::Camera(camera) => self.camera(camera, seen, check.first).await,
            Subject::Scan { cameras, .. } => (self.scan(cameras).await, Vec::new()),
        };
        let store = Store::open(self.files.incidents())
            .map_err(|err| format!("The pictures could not be saved: {err}"))?;
        if !store.has(&check.incident) {
            return Err("The incident was deleted.".into());
        }
        let saved = now();
        let late = !earlier.is_empty();
        let mut stills = earlier;
        for picture in taken {
            let token = store
                .save_still(&check.incident, &picture.jpeg)
                .map_err(|err| format!("The pictures could not be saved: {err}"))?;
            stills.push(Still {
                token,
                camera: picture.camera,
                shows: picture.at,
                saved,
                close: picture.close,
            });
        }
        if late {
            stills.sort_by_key(|still| still.shows);
        }
        stills
            .retain(|still| fs::metadata(store.still_path(&check.incident, &still.token)).is_ok());
        Ok(Package {
            requests: 0,
            stills,
            evidence: evidence(details),
        })
    }
}

fn pack(
    camera: &str,
    before: Vec<(u64, Vec<u8>)>,
    frames: Vec<Option<(u64, Vec<u8>)>>,
    area: Option<Area>,
) -> Vec<Taken> {
    let mut out = Vec::new();
    let after = frames
        .get(AFTER)
        .and_then(Option::as_ref)
        .or_else(|| frames.iter().flatten().next())
        .cloned();
    for (at, jpeg) in before {
        let place = area.and_then(|area| close(camera, at, &jpeg, area));
        out.push(whole(camera, at, jpeg));
        out.extend(place);
    }
    match area {
        Some(area) => {
            out.extend(after.map(|(at, jpeg)| whole(camera, at, jpeg)));
            out.extend(
                frames
                    .iter()
                    .flatten()
                    .filter_map(|(at, jpeg)| close(camera, *at, jpeg, area)),
            );
        }
        None => out.extend(
            frames
                .into_iter()
                .step_by(AFTER)
                .flatten()
                .map(|(at, jpeg)| whole(camera, at, jpeg)),
        ),
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: &[u8] = include_bytes!("../../security-agent/test-picture.jpg");
    const AREA: Area = Area {
        x: 0.4,
        y: 0.2,
        w: 0.1,
        h: 0.3,
    };

    fn frames(count: u64) -> Vec<Option<(u64, Vec<u8>)>> {
        (0..count)
            .map(|step| Some((1000 + step / 2, PICTURE.to_vec())))
            .collect()
    }

    #[test]
    fn a_package_has_the_view_before_and_after_and_close_ups() {
        let before = vec![(996, PICTURE.to_vec())];
        let kinds = |taken: &[Taken]| -> Vec<(u64, bool)> {
            taken.iter().map(|one| (one.at, one.close)).collect()
        };
        let all = pack("gate", before, frames(8), Some(AREA));
        assert_eq!(all.len(), 11);
        assert_eq!(
            kinds(&all)[..4],
            [(996, false), (996, true), (1001, false), (1000, true)]
        );
        let late = pack("gate", Vec::new(), frames(8), Some(AREA));
        assert_eq!(late.len(), 9, "a missing earlier picture is left out");
        let mut some = frames(8);
        some[2] = None;
        assert_eq!(pack("gate", Vec::new(), some, Some(AREA)).len(), 8);
        let unplaced = pack("gate", Vec::new(), frames(8), None);
        assert!(unplaced.len() == 4 && unplaced.iter().all(|one| !one.close));
    }

    #[test]
    fn a_person_comes_first_and_is_followed_when_checking_again() {
        let one = |label: &str, started: f64, last| Detection {
            label: label.into(),
            started,
            ended: false,
            score: None,
            zones: Vec::new(),
            area: Some(AREA),
            path: Vec::new(),
            last,
        };
        let car = Detection {
            area: Some(Area { x: 0.0, ..AREA }),
            ..one("car", 1.0, None)
        };
        let found = [car, one("person", 2.0, Some((0.75, 0.9)))];
        assert_eq!(main_one(&found, true), Some(AREA));
        let again = main_one(&found, false).unwrap();
        assert!((again.x - 0.7).abs() < 0.001 && (again.y - 0.6).abs() < 0.001);
        assert_eq!(main_one(&[], true), None);
    }
}
