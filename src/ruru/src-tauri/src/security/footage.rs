use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::Arc,
};

use super::{
    Footage, FootagePiece, Video,
    film::{self, Film, SCALE},
    frigate::{self, Presence, Recorded},
    incident::Incident,
    now,
    store::Store,
};
use crate::remote::{Clip, Missing, clip_address, fetch_clip};

const AFTER: u64 = 5;
const AFTER_A_TRIGGER: u64 = 30;
const LONGEST: u64 = 5 * 60;
const MOST_SECONDS: u64 = 20 * 60;
const MOST_BYTES: u64 = 1024 * 1024 * 1024;
const LATE: u64 = 90;
const TOGETHER: f64 = 1.0;
const SLIVER: f64 = 1.0;
const INSIDE: f64 = 0.05;
const FEWEST: f64 = 20.0;
const FEWEST_AT_FIRST: f64 = 8.0;
const GROWTH: u64 = 4;
const AGAIN: u64 = 5;
const AGAIN_FAILED: u64 = 15;
const GIVE_UP: u64 = 15 * 60;
const PATIENCE: u64 = 60;
const LITTLE: f64 = 5.0;
const SAME: u64 = 1000;
const DRIFT: u64 = 500;

#[derive(Debug, Clone, PartialEq)]
struct Stretch {
    camera: String,
    from: f64,
    to: f64,
    over: bool,
    cut: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Ask {
    camera: String,
    from: f64,
    to: f64,
    over: bool,
    limit: f64,
    fewest: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Pick {
    Wait,
    Gone(f64),
    Take(f64, f64),
}

struct Take {
    camera: String,
    asked: f64,
    from: f64,
    to: f64,
    film: Film,
    joined: bool,
}

pub enum Work {
    Look(Ask),
    Join(Join),
}

pub struct Join {
    id: String,
    films: Vec<(String, f64, Film)>,
    footage: Footage,
    span: (u64, u64),
}

pub enum Done {
    Taken { from: f64, to: f64, film: Film },
    Wait,
    Gone(f64),
    Refused(String),
    Failed(String),
    Joined(Vec<Film>, Footage),
    Lost(String),
}

struct Job {
    id: String,
    stretches: Vec<Stretch>,
    triggers: Vec<u64>,
    ended: Option<u64>,
    began: u64,
    takes: Vec<Take>,
    gone: Vec<(String, f64, f64)>,
    refused: BTreeSet<String>,
    rest: BTreeMap<String, u64>,
    footage: Footage,
    lost: bool,
    asked: bool,
    failing: Option<u64>,
    first: u32,
}

#[derive(Default)]
pub struct Reels {
    jobs: Vec<Job>,
}

fn real(seconds: u64) -> f64 {
    seconds as f64
}

fn ticks(count: u64) -> f64 {
    count as f64 / f64::from(SCALE)
}

fn thousandths(seconds: f64) -> u64 {
    (seconds * 1000.0).round().max(0.0) as u64
}

fn goes_on(before: &FootagePiece, after: &FootagePiece) -> bool {
    let expected = before.from + (after.at - before.at);
    before.camera == after.camera && after.from.abs_diff(expected) <= DRIFT
}

fn stretches(incident: &Incident, before: u64, now: u64) -> Vec<Stretch> {
    let mut all: Vec<Stretch> = Vec::new();
    let mut add = |camera: &String, began: u64, ends: u64, over: bool| {
        let from = began.saturating_sub(before);
        let to = ends.clamp(from, from + LONGEST);
        all.push(Stretch {
            camera: camera.clone(),
            from: real(from),
            to: real(to),
            over: over || to < ends,
            cut: to < ends,
        });
    };
    for review in incident.reviews.values() {
        let began = if review.started == 0 {
            incident.started
        } else {
            review.started
        };
        let ends = if review.ended {
            review.seen.max(began) + AFTER
        } else {
            incident.ended.unwrap_or(now).max(began)
        };
        let over = review.ended || incident.ended.is_some();
        add(&review.camera, began, ends, over);
    }
    for asked in &incident.requests {
        for camera in &asked.near {
            add(camera, asked.at, asked.at + AFTER_A_TRIGGER, true);
        }
    }
    let nothing = incident.reviews.is_empty() && incident.near().is_empty();
    if let Some(asked) = incident.requests.first()
        && incident.ended.is_some()
        && nothing
    {
        for camera in &incident.cameras {
            add(camera, asked.at, asked.at + AFTER_A_TRIGGER, true);
        }
    }
    all.sort_by(|a, b| {
        let camera = a.camera.cmp(&b.camera);
        camera.then(a.from.total_cmp(&b.from))
    });
    let mut merged: Vec<Stretch> = Vec::new();
    for one in all {
        match merged.last_mut() {
            Some(last) if last.camera == one.camera && one.from <= last.to + TOGETHER => {
                if one.to > last.to {
                    (last.to, last.over, last.cut) = (one.to, one.over, one.cut);
                }
            }
            _ => merged.push(one),
        }
    }
    merged.sort_by(|a, b| a.from.total_cmp(&b.from));
    merged
}

fn pick(saved: &[Recorded], ask: &Ask, now: u64) -> Pick {
    let late = real(now) > ask.to + real(LATE);
    let mut runs: Vec<Recorded> = Vec::new();
    for one in saved.iter().filter(|one| one.to > ask.from + SLIVER) {
        match runs.last_mut() {
            Some(run) if one.from <= run.to + TOGETHER => run.to = run.to.max(one.to),
            _ => runs.push(*one),
        }
    }
    let first = runs.first().filter(|run| run.from < ask.to);
    let Some(run) = first else {
        let missing = late || !runs.is_empty();
        return if missing {
            Pick::Gone(ask.to)
        } else {
            Pick::Wait
        };
    };
    if run.from > ask.from + TOGETHER {
        return Pick::Gone(run.from);
    }
    let holding = saved
        .iter()
        .find(|one| one.from < ask.to && one.to >= ask.to);
    let end = holding
        .filter(|_| ask.over)
        .map_or(run.to, |one| one.to.min(run.to));
    let end = end.min(ask.limit);
    let whole = ask.over && end >= ask.to;
    if whole || late || runs.len() > 1 || end - ask.from >= ask.fewest {
        Pick::Take(ask.from.max(run.from), end)
    } else {
        Pick::Wait
    }
}

impl Job {
    fn new(id: &str, footage: Footage, now: u64) -> Self {
        Self {
            id: id.into(),
            stretches: Vec::new(),
            triggers: Vec::new(),
            ended: None,
            began: now,
            takes: Vec::new(),
            gone: Vec::new(),
            refused: BTreeSet::new(),
            rest: BTreeMap::new(),
            first: footage.number,
            footage,
            lost: false,
            asked: false,
            failing: None,
        }
    }

    fn see(&mut self, incident: &Incident, before: u64, now: u64) {
        self.stretches = stretches(incident, before, now);
        self.triggers = incident.requests.iter().map(|asked| asked.at).collect();
        self.ended = incident.ended;
    }

    fn plays(&self) -> u64 {
        let ticks: u64 = self.takes.iter().map(|take| take.film.plays()).sum();
        ticks / u64::from(SCALE)
    }

    fn is_full(&self) -> bool {
        let size: u64 = self.takes.iter().map(|take| take.film.size()).sum();
        self.plays() >= MOST_SECONDS || size >= MOST_BYTES
    }

    fn missing(&self, stretch: &Stretch) -> Option<(f64, f64, f64)> {
        let taken = self
            .takes
            .iter()
            .map(|take| (&take.camera, take.asked, take.to));
        let gone = self
            .gone
            .iter()
            .map(|(camera, from, to)| (camera, *from, *to));
        let mut known: Vec<(f64, f64)> = taken
            .chain(gone)
            .filter(|(camera, ..)| **camera == stretch.camera)
            .map(|(_, from, to)| (from, to))
            .collect();
        known.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut from = stretch.from;
        for (starts, ends) in known {
            if starts > from + SLIVER {
                return (stretch.to > from + SLIVER)
                    .then(|| (from, stretch.to.min(starts), starts));
            }
            from = from.max(ends);
        }
        (stretch.to > from + SLIVER).then_some((from, stretch.to, f64::INFINITY))
    }

    fn is_cut(&self) -> bool {
        self.is_full() && !self.lacking().is_empty()
            || self.stretches.iter().any(|stretch| stretch.cut)
    }

    fn wanted(&self) -> Vec<Ask> {
        if self.is_full() {
            Vec::new()
        } else {
            self.lacking()
        }
    }

    fn lacking(&self) -> Vec<Ask> {
        let first = self.takes.is_empty();
        self.stretches
            .iter()
            .filter(|stretch| !self.refused.contains(&stretch.camera))
            .filter_map(|stretch| {
                let (from, to, limit) = self.missing(stretch)?;
                Some(Ask {
                    camera: stretch.camera.clone(),
                    from,
                    to,
                    over: stretch.over || to < stretch.to,
                    limit,
                    fewest: if first { FEWEST_AT_FIRST } else { FEWEST },
                })
            })
            .collect()
    }

    fn is_given_up(&self, now: u64) -> bool {
        let unanswered = self.failing.filter(|_| self.asked);
        unanswered.is_some_and(|since| now >= since + PATIENCE)
            || self
                .ended
                .is_some_and(|ended| now > ended.max(self.began) + GIVE_UP)
    }

    fn end(&self) -> Option<Video> {
        let lacking = !self.is_full() && !self.lacking().is_empty();
        let unread = self.lost || lacking || !self.refused.is_empty();
        if self.footage.number == 0 {
            return Some(if unread { Video::Failed } else { Video::Gone });
        }
        if self.footage.number == self.first {
            return Some(Video::Kept);
        }
        (unread || self.missed() > LITTLE).then_some(Video::Partial)
    }

    fn missed(&self) -> f64 {
        self.gone.iter().map(|(_, from, to)| to - from).sum()
    }

    fn is_whole(&self) -> bool {
        let read = self.wanted().is_empty() && self.refused.is_empty();
        self.ended.is_some() && read && self.missed() <= LITTLE
    }

    fn replaces(&self) -> bool {
        self.is_better() || self.asked && self.is_whole()
    }

    fn is_settled(&self, now: u64) -> bool {
        self.is_given_up(now) || self.wanted().is_empty()
    }

    fn is_done(&self, now: u64) -> bool {
        let left = self.takes.iter().any(|take| !take.joined);
        self.ended.is_some() && (self.lost || self.is_settled(now) && !(left && self.replaces()))
    }

    fn is_better(&self) -> bool {
        let plays: u64 = self.takes.iter().map(|take| take.film.plays()).sum();
        thousandths(ticks(plays)) + SAME >= self.footage.length
    }

    fn sort(&mut self) {
        let stretches = &self.stretches;
        let place = |take: &Take| {
            let within = stretches.iter().find(|stretch| {
                stretch.camera == take.camera
                    && stretch.from <= take.asked + SLIVER
                    && take.asked <= stretch.to
            });
            within.map_or(take.from, |stretch| stretch.from)
        };
        self.takes.sort_by(|a, b| {
            let stretch = place(a).total_cmp(&place(b));
            let camera = stretch.then_with(|| a.camera.cmp(&b.camera));
            camera.then(a.from.total_cmp(&b.from))
        });
    }

    fn next(&mut self, now: u64) -> Option<Work> {
        if self.lost {
            return None;
        }
        let seconds = |joined: bool| -> u64 {
            let takes = self.takes.iter().filter(|take| take.joined == joined);
            takes.map(|take| take.film.plays()).sum()
        };
        let (old, new) = (seconds(true), seconds(false));
        if new > 0 && self.replaces() && (new >= old / GROWTH || self.is_settled(now)) {
            return Some(Work::Join(self.join(now)));
        }
        if self.is_given_up(now) {
            return None;
        }
        self.wanted()
            .into_iter()
            .find(|ask| self.rest.get(&ask.camera).is_none_or(|until| now >= *until))
            .map(Work::Look)
    }

    fn join(&mut self, now: u64) -> Join {
        self.sort();
        let mut pieces: Vec<FootagePiece> = Vec::new();
        let mut at = 0.0;
        for take in &self.takes {
            for part in take.film.parts() {
                let from = take.from + ticks(part.starts);
                let piece = FootagePiece {
                    camera: take.camera.clone(),
                    from: thousandths(from),
                    to: thousandths(from + ticks(part.length)),
                    at: thousandths(at + ticks(part.plays)),
                    tracked: None,
                };
                match pieces.last_mut() {
                    Some(last) if goes_on(last, &piece) => last.to = last.to.max(piece.to),
                    _ => pieces.push(piece),
                }
            }
            at += ticks(take.film.plays());
        }
        let starts = self.takes.iter().map(|take| take.from);
        let ends = self.takes.iter().map(|take| take.to);
        let span = (
            starts.fold(f64::MAX, f64::min) as u64,
            ends.fold(0.0, f64::max).ceil() as u64,
        );
        Join {
            id: self.id.clone(),
            films: self
                .takes
                .iter()
                .map(|take| (take.camera.clone(), take.from, take.film.clone()))
                .collect(),
            footage: Footage {
                number: self.footage.number + 1,
                length: thousandths(at),
                pieces,
                triggers: self.triggers.clone(),
                more: self.ended.is_none() || !self.is_settled(now),
                cut: self.is_cut(),
            },
            span,
        }
    }

    fn done(&mut self, ask: Option<&Ask>, done: Done, now: u64) -> Option<String> {
        if ask.is_some() {
            self.failing = matches!(done, Done::Failed(_)).then(|| self.failing.unwrap_or(now));
        }
        match (ask, done) {
            (Some(ask), Done::Taken { from, to, film }) => self.takes.push(Take {
                camera: ask.camera.clone(),
                asked: ask.from.min(from),
                from,
                to,
                film,
                joined: false,
            }),
            (Some(ask), Done::Wait) => {
                self.rest.insert(ask.camera.clone(), now + AGAIN);
            }
            (Some(ask), Done::Gone(until)) => {
                self.gone.push((ask.camera.clone(), ask.from, until));
            }
            (Some(ask), Done::Refused(why)) => {
                self.refused.insert(ask.camera.clone());
                return Some(why);
            }
            (Some(ask), Done::Failed(why)) => {
                self.rest.insert(ask.camera.clone(), now + AGAIN_FAILED);
                return Some(why);
            }
            (_, Done::Joined(films, footage)) => {
                for (take, film) in self.takes.iter_mut().zip(films) {
                    take.film = film;
                    take.joined = true;
                }
                self.footage = footage;
            }
            (_, Done::Lost(why)) => {
                self.takes.clear();
                self.lost = true;
                return Some(why);
            }
            _ => {}
        }
        None
    }
}

impl Reels {
    pub fn follow(&mut self, incident: &Incident, before: u64, now: u64, store: &Store) {
        let known = self.jobs.iter().position(|job| job.id == incident.id);
        let at = known.unwrap_or_else(|| {
            store.clear_takes(&incident.id);
            let footage = store.footage(&incident.id).unwrap_or_default();
            let at = self.jobs.partition_point(|job| !job.asked);
            self.jobs.insert(at, Job::new(&incident.id, footage, now));
            at
        });
        self.jobs[at].see(incident, before, now);
    }

    pub fn ask(&mut self, incident: &Incident, before: u64, now: u64, store: &Store) {
        self.follow(incident, before, now, store);
        if let Some(job) = self.jobs.iter_mut().find(|job| job.id == incident.id) {
            job.asked = true;
        }
        self.jobs.sort_by_key(|job| job.asked);
    }

    pub fn ended(&self) -> impl Iterator<Item = &str> {
        let ended = self.jobs.iter().filter(|job| job.ended.is_some());
        ended.map(|job| job.id.as_str())
    }

    pub fn answers(&self, now: u64) -> Vec<(String, Option<Video>)> {
        let over = |job: &&Job| job.asked && job.is_done(now);
        let over = self.jobs.iter().filter(over);
        over.map(|job| (job.id.clone(), job.end())).collect()
    }

    pub fn is_making(&self, id: &str) -> bool {
        self.jobs.iter().any(|job| job.id == id)
    }

    pub fn next(&mut self, now: u64) -> Option<(String, Work)> {
        self.jobs
            .iter_mut()
            .find_map(|job| Some((job.id.clone(), job.next(now)?)))
    }

    pub fn done(&mut self, id: &str, ask: Option<&Ask>, done: Done, now: u64) -> Option<String> {
        let job = self.jobs.iter_mut().find(|job| job.id == id)?;
        job.done(ask, done, now)
    }

    pub fn finished(&mut self, now: u64) -> Vec<(String, Footage)> {
        let (done, left) = std::mem::take(&mut self.jobs)
            .into_iter()
            .partition(|job| job.is_done(now));
        self.jobs = left;
        done.into_iter()
            .filter(|job| job.footage.more && job.footage.number > 0)
            .map(|job| {
                let footage = Footage {
                    more: false,
                    cut: job.is_cut(),
                    ..job.footage
                };
                (job.id, footage)
            })
            .collect()
    }

    pub fn forget(&mut self, keep: impl Fn(&str) -> bool) {
        self.jobs.retain(|job| keep(&job.id));
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| err.to_string())
        .and_then(|result| result)
}

pub async fn look(client: &reqwest::Client, base: &str, ask: &Ask, to: PathBuf) -> Done {
    let saved = match frigate::segments(client, base, &ask.camera, ask.from, ask.to).await {
        Ok(saved) => saved,
        Err(err) => return Done::Failed(err.to_string()),
    };
    let (from, until) = match pick(&saved, ask, now()) {
        Pick::Wait => return Done::Wait,
        Pick::Gone(until) => return Done::Gone(until),
        Pick::Take(from, until) => (from, until),
    };
    let begins = if saved.iter().any(|one| (one.from - from).abs() < INSIDE) {
        from + INSIDE
    } else {
        from
    };
    let url = match clip_address(base, &ask.camera, begins, until) {
        Ok(url) => url,
        Err(why) => return Done::Failed(why),
    };
    let clip: Arc<Clip> = match fetch_clip(client, url, to).await {
        Ok(clip) => Arc::new(clip),
        Err(Missing::Gone) => return Done::Gone(until),
        Err(Missing::Failed(why)) => return Done::Failed(why),
    };
    let read = blocking(move || {
        let named = |err| format!("Footage from a camera cannot be joined: {err}");
        Film::read(clip).map_err(named)
    });
    match read.await {
        Ok(film) => Done::Taken {
            from: until - ticks(film.lasts()),
            to: until,
            film,
        },
        Err(why) => Done::Refused(why),
    }
}

fn mark(pieces: &mut [FootagePiece], seen: &[Presence]) {
    for piece in pieces {
        let mut spans: Vec<(u64, u64)> = seen
            .iter()
            .filter(|one| one.camera == piece.camera)
            .map(|one| {
                let to = one.to.map_or(piece.to, thousandths);
                (thousandths(one.from).max(piece.from), to.min(piece.to))
            })
            .filter(|(from, to)| from < to)
            .collect();
        spans.sort_unstable();
        let mut merged: Vec<(u64, u64)> = Vec::new();
        for (from, to) in spans {
            match merged.last_mut() {
                Some(last) if from <= last.1 => last.1 = last.1.max(to),
                _ => merged.push((from, to)),
            }
        }
        piece.tracked = Some(merged);
    }
}

pub async fn join(client: &reqwest::Client, base: &str, join: Join, root: PathBuf) -> Done {
    let Join {
        id,
        films,
        mut footage,
        span,
    } = join;
    let mut cameras: Vec<String> = films.iter().map(|(camera, ..)| camera.clone()).collect();
    cameras.sort();
    cameras.dedup();
    match frigate::presences(client, base, &cameras, span.0, span.1).await {
        Ok(seen) => mark(&mut footage.pieces, &seen),
        Err(err) => eprintln!("Ruru security agent: footage goes without what was tracked: {err}"),
    }
    let written = blocking(move || {
        let failed = |err: std::io::Error| format!("The footage could not be saved: {err}");
        let store = Store::open(root).map_err(failed)?;
        let films: Vec<Film> = films.into_iter().map(|(.., film)| film).collect();
        let joined = store
            .save_footage(&id, &footage, |file, path| film::join(&films, file, path))
            .map_err(failed)?;
        Ok((joined, footage))
    });
    match written.await {
        Ok((joined, footage)) => Done::Joined(joined, footage),
        Err(why) => Done::Lost(why),
    }
}

#[cfg(test)]
pub mod tests {
    use tokio::sync::mpsc::UnboundedReceiver;

    use super::*;
    use crate::security::{
        film::tests::{Shoot, saved, shoot},
        frigate::{ReviewEvent, Severity, Stage},
        incident::Engine,
        store::TestDir,
        testing::{request, server},
    };

    const AT: u64 = 1_790_000_000;

    fn review(id: &str, camera: &str, stage: Stage) -> ReviewEvent {
        ReviewEvent {
            id: id.into(),
            camera: camera.into(),
            severity: Severity::Alert,
            stage,
            objects: vec!["person".into()],
            detections: Vec::new(),
        }
    }

    fn incident(fill: impl FnOnce(&mut Engine)) -> Incident {
        let mut engine = Engine::default();
        fill(&mut engine);
        engine.take_changed().remove(0)
    }

    fn id() -> String {
        format!("{AT}-ab")
    }

    fn named(camera: &str, at: u64) -> String {
        format!("{at}.5-{camera}")
    }

    fn spans(all: &[Stretch]) -> Vec<(&str, i64, i64, bool)> {
        let after = |time: f64| time as i64 - AT as i64;
        all.iter()
            .map(|one| {
                (
                    one.camera.as_str(),
                    after(one.from),
                    after(one.to),
                    one.over,
                )
            })
            .collect()
    }

    #[test]
    fn footage_covers_each_camera_from_before_its_trigger() {
        let going = incident(|engine| {
            engine.review(review(&named("gate", AT), "gate", Stage::New), AT, id);
            engine.review(
                review(&named("yard", AT + 8), "yard", Stage::New),
                AT + 8,
                id,
            );
            engine.review(
                review(&named("yard", AT + 8), "yard", Stage::End),
                AT + 20,
                id,
            );
            engine.review(
                review(&named("yard", AT + 22), "yard", Stage::New),
                AT + 22,
                id,
            );
            engine.review(
                review(&named("yard", AT + 22), "yard", Stage::End),
                AT + 30,
                id,
            );
        });
        assert_eq!(
            spans(&stretches(&going, 5, AT + 40)),
            [("gate", -5, 40, false), ("yard", 3, 35, true)]
        );
        assert_eq!(
            spans(&stretches(&going, 0, AT + 900))[0],
            ("gate", 0, 300, true),
            "one camera does not fill the whole video"
        );
        assert!(stretches(&going, 0, AT + 900)[0].cut);
        assert!(!stretches(&going, 0, AT + 40)[0].cut);
    }

    #[test]
    fn a_trigger_without_events_still_gets_footage() {
        let cameras = ["gate".to_string(), "yard".to_string()];
        let mut beam = request("Beam");
        let mut asked = incident(|engine| engine.request(&cameras, &beam, AT, id));
        assert_eq!(stretches(&asked, 5, AT + 60), [], "events may still come");
        asked.ended = Some(AT + 90);
        let all = stretches(&asked, 5, AT + 100);
        assert_eq!(
            spans(&all),
            [("gate", -5, 30, true), ("yard", -5, 30, true)]
        );
        beam.near = vec!["yard".into()];
        let near = incident(|engine| engine.request(&cameras, &beam, AT, id));
        let all = stretches(&near, 5, AT + 1);
        assert_eq!(spans(&all), [("yard", -5, 30, true)]);
    }

    fn recorded(all: &[(u64, u64)]) -> Vec<Recorded> {
        let real = |after: u64| real(AT + after);
        all.iter()
            .map(|(from, to)| Recorded {
                from: real(*from),
                to: real(*to),
            })
            .collect()
    }

    #[test]
    fn only_what_frigate_has_saved_is_taken() {
        let at = |after: u64| real(AT + after);
        let ask = |from, to, over| Ask {
            camera: "gate".into(),
            from: at(from),
            to: at(to),
            over,
            limit: f64::INFINITY,
            fewest: FEWEST,
        };
        let picked = |all: &[(u64, u64)], ask: &Ask, now| pick(&recorded(all), ask, AT + now);
        let going = ask(5, 40, false);
        assert_eq!(picked(&[], &going, 40), Pick::Wait);
        assert_eq!(picked(&[(0, 10), (10, 20)], &going, 40), Pick::Wait);
        let more = [(0, 10), (10, 20), (20, 30)];
        assert_eq!(picked(&more, &going, 40), Pick::Take(at(5), at(30)));
        let over = ask(5, 25, true);
        assert_eq!(picked(&more, &over, 30), Pick::Take(at(5), at(30)));
        assert_eq!(
            picked(&more[..2], &over, 30),
            Pick::Wait,
            "the end is coming"
        );
        assert_eq!(
            picked(&more[..2], &over, 200),
            Pick::Take(at(5), at(20)),
            "the end never came"
        );
        assert_eq!(picked(&[], &over, 200), Pick::Gone(at(25)));
        let gap = [(0, 10), (30, 40)];
        assert_eq!(picked(&gap, &going, 41), Pick::Take(at(5), at(10)));
        assert_eq!(picked(&gap, &ask(10, 40, false), 41), Pick::Gone(at(30)));
        let before = Ask {
            limit: at(25),
            ..over
        };
        assert_eq!(picked(&more, &before, 41), Pick::Take(at(5), at(25)));
    }

    const GATE: Shoot = Shoot {
        sets: b"gate",
        wide: 160,
        seconds: 10,
        pause: 0,
    };

    fn taken(dir: &TestDir, ask: &Ask, seconds: u32) -> Done {
        let film = Film::read(saved(dir, "take", &shoot(&Shoot { seconds, ..GATE }))).unwrap();
        let to = ask.from + f64::from(seconds);
        Done::Taken {
            from: ask.from,
            to,
            film,
        }
    }

    fn looks(reels: &mut Reels, now: u64) -> Option<Ask> {
        match reels.next(now)?.1 {
            Work::Look(ask) => Some(ask),
            Work::Join(_) => None,
        }
    }

    #[test]
    fn a_video_grows_in_steps_and_one_that_cannot_be_saved_stops() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let mut saved = incident(|engine| {
            engine.review(review(&named("gate", AT), "gate", Stage::New), AT, id);
        });
        store.save(&saved).unwrap();
        let mut reels = Reels::default();
        reels.follow(&saved, 0, AT + 60, &store);
        let ask = looks(&mut reels, AT + 60).unwrap();
        assert_eq!(ask.fewest, FEWEST_AT_FIRST);
        assert_eq!(reels.done(&saved.id, Some(&ask), Done::Wait, AT + 60), None);
        assert!(reels.next(AT + 61).is_none(), "it asks again later");
        let ask = looks(&mut reels, AT + 60 + AGAIN).unwrap();
        reels.done(&saved.id, Some(&ask), taken(&dir, &ask, 40), AT + 65);
        let Some((_, Work::Join(first))) = reels.next(AT + 65) else {
            panic!("the first footage is shown at once");
        };
        assert!(first.footage.more && !first.footage.cut);
        assert_eq!((first.footage.number, first.footage.length), (1, 40_000));
        let films = first.films.iter().map(|(.., film)| film.clone()).collect();
        reels.done(&saved.id, None, Done::Joined(films, first.footage), AT + 66);
        let ask = looks(&mut reels, AT + 66).unwrap();
        assert_eq!((ask.from, ask.fewest), (real(AT + 40), FEWEST));
        reels.done(&saved.id, Some(&ask), taken(&dir, &ask, 9), AT + 66);
        assert!(looks(&mut reels, AT + 66).is_some(), "too little to join");
        saved.ended = Some(AT + 49);
        reels.follow(&saved, 0, AT + 67, &store);
        let Some((_, Work::Join(last))) = reels.next(AT + 67) else {
            panic!("the end is joined, however short");
        };
        assert!(!last.footage.more);
        assert_eq!(last.footage.pieces.len(), 1, "one stretch of one camera");
        assert_eq!(last.footage.length, 49_000);
        let lost = Done::Lost("The disk is full.".into());
        assert!(reels.done(&saved.id, None, lost, AT + 68).is_some());
        assert!(reels.next(AT + 90).is_none());
        let finished = reels.finished(AT + 90);
        assert!(finished.len() == 1 && !finished[0].1.more);
        assert!(!reels.is_making(&saved.id));
    }

    #[test]
    fn a_camera_that_cannot_be_joined_leaves_the_others() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let both = incident(|engine| {
            engine.review(review(&named("gate", AT), "gate", Stage::New), AT, id);
            engine.review(
                review(&named("yard", AT + 1), "yard", Stage::New),
                AT + 1,
                id,
            );
        });
        store.save(&both).unwrap();
        let mut reels = Reels::default();
        reels.follow(&both, 0, AT + 60, &store);
        let ask = looks(&mut reels, AT + 60).unwrap();
        assert_eq!(ask.camera, "gate");
        let refused = Done::Refused("H.264 only".into());
        assert!(reels.done(&both.id, Some(&ask), refused, AT + 60).is_some());
        let ask = looks(&mut reels, AT + 60).unwrap();
        assert_eq!(ask.camera, "yard");
        let failed = Done::Failed("Frigate is down.".into());
        assert!(reels.done(&both.id, Some(&ask), failed, AT + 60).is_some());
        assert!(reels.next(AT + 61).is_none());
        assert!(looks(&mut reels, AT + 60 + AGAIN_FAILED).is_some());
        store.delete(&both.id).unwrap();
        reels.forget(|id| store.has(id));
        assert!(!reels.is_making(&both.id));
    }

    #[test]
    fn a_video_stops_growing_at_its_limit_and_says_so() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let mut long = incident(|engine| {
            for hour in 0..5 {
                let at = AT + hour * 1000;
                engine.review(review(&named("gate", at), "gate", Stage::New), at, id);
                engine.review(review(&named("gate", at), "gate", Stage::End), at + 400, id);
            }
        });
        long.ended = Some(AT + 4500);
        store.save(&long).unwrap();
        let mut reels = Reels::default();
        reels.follow(&long, 0, AT + 4500, &store);
        for _ in 0..4 {
            let ask = reels.jobs[0].wanted().remove(0);
            assert_eq!(ask.to - ask.from, real(LONGEST));
            reels.done(&long.id, Some(&ask), taken(&dir, &ask, 300), AT + 4500);
        }
        assert!(reels.jobs[0].is_full());
        let Some((_, Work::Join(join))) = reels.next(AT + 4500) else {
            panic!("what fits is joined");
        };
        assert!(join.footage.cut && !join.footage.more);
        assert_eq!(join.footage.length, MOST_SECONDS * 1000);
        assert_eq!(join.footage.pieces.len(), 4);
    }

    #[test]
    fn what_frigate_tracked_is_kept_with_each_piece() {
        let piece = |camera: &str, from| FootagePiece {
            camera: camera.into(),
            from,
            to: from + 10_000,
            at: 0,
            tracked: None,
        };
        let seen = |camera: &str, from, to| Presence {
            camera: camera.into(),
            from,
            to,
        };
        let mut pieces = [piece("gate", 10_000), piece("yard", 10_000)];
        mark(
            &mut pieces,
            &[
                seen("gate", 16.0, None),
                seen("gate", 1.0, Some(12.5)),
                seen("gate", 12.0, Some(13.0)),
                seen("gate", 30.0, None),
            ],
        );
        let gate = vec![(10_000, 13_000), (16_000, 20_000)];
        assert_eq!(pieces[0].tracked, Some(gate));
        assert_eq!(pieces[1].tracked, Some(Vec::new()), "nothing was tracked");
    }

    pub async fn frigate(at: u64) -> (String, UnboundedReceiver<String>) {
        server(move |line| {
            if line.contains("/recordings?") {
                let all = if line.contains("/gate/") {
                    vec![(0, 10), (10, 20), (50, 60), (60, 70)]
                } else {
                    vec![(0, 10), (10, 20), (20, 30)]
                };
                let all: Vec<_> = all
                    .into_iter()
                    .map(|(from, to)| {
                        serde_json::json!({ "start_time": at + from, "end_time": at + to })
                    })
                    .collect();
                serde_json::to_vec(&all).unwrap()
            } else if line.contains("/api/events?") {
                serde_json::json!([
                    { "camera": "gate", "start_time": at + 12, "end_time": at + 15 },
                ])
                .to_string()
                .into_bytes()
            } else {
                let parts: Vec<&str> = line.split('/').collect();
                let (from, to) = (parts[4], parts[6]);
                let time = |text: &str| text.parse::<f64>().unwrap();
                let gate = parts[2] == "gate";
                shoot(&Shoot {
                    sets: if gate { b"gate" } else { b"the yard" },
                    wide: if gate { 160 } else { 320 },
                    seconds: (time(to) - time(from)).round() as u32,
                    pause: 0,
                })
            }
        })
        .await
    }

    async fn make(reels: &mut Reels, base: &str, store: &Store, dir: &TestDir) {
        let client = crate::frigate::client().unwrap();
        let mut number = 0;
        while let Some((id, work)) = reels.next(now()) {
            number += 1;
            let (ask, done) = match work {
                Work::Look(ask) => {
                    let path = store.take_path(&id, number);
                    let done = look(&client, base, &ask, path).await;
                    (Some(ask), done)
                }
                Work::Join(work) => (None, join(&client, base, work, dir.0.clone()).await),
            };
            assert_eq!(reels.done(&id, ask.as_ref(), done, now()), None);
        }
    }

    #[test]
    fn a_video_that_was_asked_for_says_how_it_went() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let mut old = incident(|engine| {
            engine.request(&["gate".into(), "yard".into()], &request("Beam"), AT, id);
        });
        old.ended = Some(AT + 60);
        let mut newer = old.clone();
        newer.id = format!("{}-ab", AT + 5000);
        for one in [&old, &newer] {
            store.save(one).unwrap();
        }
        let now = AT + 90_000;
        let answer = |act: &dyn Fn(&mut Reels, &Ask, u64)| {
            let mut reels = Reels::default();
            reels.ask(&old, 0, now, &store);
            assert_eq!(reels.ended().collect::<Vec<_>>(), [old.id.as_str()]);
            let mut time = now;
            while !reels.jobs[0].is_done(time) {
                time += 1;
                match reels.next(time) {
                    Some((_, Work::Look(ask))) => act(&mut reels, &ask, time),
                    Some((_, Work::Join(join))) => {
                        let films = join.films.into_iter().map(|(.., film)| film).collect();
                        reels.done(&old.id, None, Done::Joined(films, join.footage), time);
                    }
                    None => {}
                }
            }
            let (_, video) = reels.answers(time).remove(0);
            (video, time - now)
        };
        let gone = |reels: &mut Reels, ask: &Ask, time| {
            reels.done(&old.id, Some(ask), Done::Gone(ask.to), time);
        };
        let take = |reels: &mut Reels, ask: &Ask, time| {
            let seconds = (ask.to - ask.from) as u32;
            reels.done(&old.id, Some(ask), taken(&dir, ask, seconds), time);
        };
        assert_eq!(answer(&gone).0, Some(Video::Gone));
        assert_eq!(answer(&take).0, None, "all of it");
        let one = |reels: &mut Reels, ask: &Ask, time| match ask.camera.as_str() {
            "gate" => take(reels, ask, time),
            _ => gone(reels, ask, time),
        };
        assert_eq!(answer(&one).0, Some(Video::Partial));
        let refused = |reels: &mut Reels, ask: &Ask, time| {
            reels.done(&old.id, Some(ask), Done::Refused("H.265".into()), time);
        };
        assert_eq!(answer(&refused).0, Some(Video::Failed));
        let (video, took) = answer(&|reels, ask, time| {
            reels.done(&old.id, Some(ask), Done::Failed("No answer".into()), time);
        });
        assert_eq!(video, Some(Video::Failed));
        assert!((PATIENCE..GIVE_UP / 2).contains(&took), "{took}");

        let had = |length| Footage {
            number: 3,
            length,
            ..Footage::default()
        };
        store.list_footage(&old.id, &had(60_000)).unwrap();
        assert_eq!(answer(&one).0, Some(Video::Kept), "it would lose a part");
        assert_eq!(answer(&gone).0, Some(Video::Kept));
        assert_eq!(answer(&take).0, None, "made again");
        store.list_footage(&old.id, &had(900_000)).unwrap();
        assert_eq!(answer(&take).0, None, "all there is, though shorter");

        let mut reels = Reels::default();
        reels.ask(&old, 0, now, &store);
        reels.follow(&newer, 0, now, &store);
        assert_eq!(reels.next(now).unwrap().0, newer.id, "it does not wait");
    }

    #[tokio::test]
    async fn an_ended_incident_becomes_one_video_without_its_blank_parts() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let mut ended = incident(|engine| {
            engine.request(&["gate".into()], &request("Beam"), AT + 6, id);
            engine.review(
                review(&named("gate", AT + 6), "gate", Stage::New),
                AT + 6,
                id,
            );
            engine.review(
                review(&named("yard", AT + 9), "yard", Stage::New),
                AT + 9,
                id,
            );
            engine.review(
                review(&named("yard", AT + 9), "yard", Stage::End),
                AT + 21,
                id,
            );
            engine.review(
                review(&named("gate", AT + 6), "gate", Stage::End),
                AT + 58,
                id,
            );
        });
        ended.ended = Some(AT + 90);
        store.save(&ended).unwrap();
        let (base, _asked) = frigate(AT).await;
        let mut reels = Reels::default();
        reels.follow(&ended, 5, now(), &store);
        make(&mut reels, &base, &store, &dir).await;
        assert_eq!(reels.finished(now()), [], "the last version said it all");
        assert!(!reels.is_making(&ended.id));

        let footage = store.footage(&ended.id).unwrap();
        assert!(!footage.more && !footage.cut);
        assert_eq!(footage.triggers, [AT + 6]);
        let after = |time: u64| time as i64 - 1000 * AT as i64;
        let shown: Vec<_> = footage
            .pieces
            .iter()
            .map(|piece| {
                (
                    piece.camera.as_str(),
                    after(piece.from),
                    after(piece.to),
                    piece.at,
                )
            })
            .collect();
        assert_eq!(
            shown,
            [
                ("gate", 1000, 20_000, 0),
                ("gate", 50_000, 70_000, 19_000),
                ("yard", 4000, 30_000, 39_000),
            ]
        );
        assert_eq!(footage.length, 65_000);
        let start = 1000 * AT;
        let tracked = Some(vec![(start + 12_000, start + 15_000)]);
        assert_eq!(footage.pieces[0].tracked, tracked);
        assert_eq!(footage.pieces[2].tracked, Some(Vec::new()));

        let files = || {
            let files = std::fs::read_dir(dir.0.join(&ended.id)).unwrap();
            let mut names: Vec<String> = files
                .map(|file| file.unwrap().file_name().into_string().unwrap())
                .collect();
            names.retain(|name| name.contains("footage") || name.contains("taking"));
            names.sort();
            names
        };
        let video = format!("footage-{}.mp4", footage.number);
        assert_eq!(files(), [&video, "footage.json"]);

        let mut again = Reels::default();
        again.follow(&ended, 5, now(), &store);
        make(&mut again, &base, &store, &dir).await;
        let second = store.footage(&ended.id).unwrap();
        assert!(second.number > footage.number);
        assert_eq!(second.pieces, footage.pieces);
        let (gone, _asked) = server(|_| b"[]".to_vec()).await;
        let mut empty = Reels::default();
        empty.follow(&ended, 5, now(), &store);
        make(&mut empty, &gone, &store, &dir).await;
        assert_eq!(empty.finished(now()), []);
        assert_eq!(store.footage(&ended.id).unwrap(), second, "nothing is lost");
    }
}
