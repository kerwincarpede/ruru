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
const PART: f64 = 60.0;
const LAG: u64 = 2 * 60;
const MOST_SECONDS: u64 = 20 * 60;
const MOST_BYTES: u64 = 1024 * 1024 * 1024;
const LATE: u64 = 90;
const TOGETHER: f64 = 1.0;
const SLIVER: f64 = 1.0;
const WHOLE_SECOND: f64 = 0.99;
const SHORT: f64 = 2.0;
const FEWEST: f64 = 20.0;
const FEWEST_AT_FIRST: f64 = 8.0;
const GROWTH: u64 = 4;
const AGAIN: u64 = 5;
const AGAIN_FAILED: u64 = 15;
const GIVE_UP: u64 = 15 * 60;
const PATIENCE: u64 = 60;
const LITTLE: f64 = 5.0;
const SAME: f64 = 1.0;
const DRIFT: u64 = 1000;

#[derive(Debug, Clone, PartialEq)]
struct Stretch {
    camera: String,
    from: f64,
    to: f64,
    over: bool,
    cut: bool,
}

#[derive(Debug, Clone, PartialEq)]
struct Moment {
    camera: String,
    from: f64,
    to: f64,
    weight: u8,
}

const ALERT: u8 = 1;
const TRIGGER: u8 = 2;

struct Span {
    camera: String,
    from: u64,
    to: u64,
    over: bool,
    moments: Vec<(u64, u8)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Ask {
    camera: String,
    from: f64,
    to: f64,
    over: bool,
    limit: f64,
    fewest: f64,
    weight: u8,
    seconds: f64,
    bytes: u64,
    saved: Option<Vec<Recorded>>,
}

#[derive(Debug, Clone, PartialEq)]
enum Pick {
    Wait,
    Gone(f64),
    Full,
    Take(Cut),
}

#[derive(Debug, Clone, PartialEq)]
struct Cut {
    from: f64,
    to: f64,
    exact: bool,
    segments: Vec<Recorded>,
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
    Listed(Vec<Recorded>),
    Taken {
        from: f64,
        to: f64,
        until: f64,
        film: Film,
    },
    Wait,
    Full,
    Gone(f64),
    Refused(String),
    Failed(String),
    Joined(Vec<Film>, Footage),
    Lost(String),
}

struct Job {
    id: String,
    stretches: Vec<Stretch>,
    moments: Vec<Moment>,
    triggers: Vec<u64>,
    ended: Option<u64>,
    began: u64,
    takes: Vec<Take>,
    gone: Vec<(String, f64, f64)>,
    unfit: Vec<(String, f64, f64)>,
    full: bool,
    saved: BTreeMap<String, Vec<Recorded>>,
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

fn on_clock<'a>(
    pieces: &'a [FootagePiece],
    camera: &'a str,
) -> impl Iterator<Item = (f64, f64)> + 'a {
    let seconds = |time: u64| time as f64 / 1000.0;
    let same = pieces.iter().filter(move |piece| piece.camera == camera);
    same.map(move |piece| (seconds(piece.from), seconds(piece.to)))
}

fn goes_on(before: &FootagePiece, after: &FootagePiece) -> bool {
    let expected = before.from + (after.at - before.at);
    before.camera == after.camera && after.from.abs_diff(expected) <= DRIFT
}

fn spans(incident: &Incident, before: u64, now: u64) -> Vec<Span> {
    let mut all: Vec<Span> = Vec::new();
    for review in incident.reviews.values() {
        let began = if review.started + LAG < incident.started {
            incident.started
        } else {
            review.started
        };
        let ends = if review.ended {
            review.seen.max(began) + AFTER
        } else {
            incident.ended.unwrap_or(now).max(began)
        };
        let raised =
            (review.alert && (began..=ends).contains(&review.heard)).then_some(review.heard);
        all.push(Span {
            camera: review.camera.clone(),
            from: began.saturating_sub(before),
            to: ends,
            over: review.ended || incident.ended.is_some(),
            moments: [began]
                .into_iter()
                .chain(raised)
                .map(|at| (at, ALERT))
                .collect(),
        });
    }
    let mut look = |camera: &String, at: u64| {
        all.push(Span {
            camera: camera.clone(),
            from: at.saturating_sub(before),
            to: at + AFTER_A_TRIGGER,
            over: true,
            moments: Vec::new(),
        });
    };
    for asked in &incident.requests {
        for camera in &asked.near {
            look(camera, asked.at);
        }
    }
    let nothing = incident.reviews.is_empty() && incident.near().is_empty();
    if let Some(asked) = incident.requests.first()
        && incident.ended.is_some()
        && nothing
    {
        for camera in &incident.cameras {
            look(camera, asked.at);
        }
    }
    all.sort_by(|a, b| a.camera.cmp(&b.camera).then(a.from.cmp(&b.from)));
    let mut merged: Vec<Span> = Vec::new();
    for mut one in all {
        match merged.last_mut() {
            Some(last)
                if last.camera == one.camera && real(one.from) <= real(last.to) + TOGETHER =>
            {
                if one.to > last.to {
                    (last.to, last.over) = (one.to, one.over);
                }
                last.moments.append(&mut one.moments);
            }
            _ => merged.push(one),
        }
    }
    for span in &mut merged {
        let asked = incident.requests.iter().map(|asked| asked.at);
        let during = asked.filter(|at| (span.from..=span.to).contains(at));
        span.moments.extend(during.map(|at| (at, TRIGGER)));
        span.moments.sort_unstable();
    }
    merged
}

fn plan(incident: &Incident, before: u64, now: u64) -> (Vec<Stretch>, Vec<Moment>) {
    let (mut stretches, mut moments) = (Vec::new(), Vec::new());
    for span in spans(incident, before, now) {
        let mut runs = vec![(span.from, span.to.min(span.from + LONGEST))];
        for (at, weight) in &span.moments {
            let after = if *weight == TRIGGER {
                AFTER_A_TRIGGER
            } else {
                AFTER
            };
            let from = at.saturating_sub(before).max(span.from);
            let to = (at + after).min(span.to);
            let kept = runs.last().map_or(span.from, |run| run.1);
            if to > kept {
                let from = from.max(kept);
                runs.push((from, span.to.min(from + LONGEST)));
            }
            moments.push(Moment {
                camera: span.camera.clone(),
                from: real(from),
                to: real(to),
                weight: *weight,
            });
        }
        for (place, (from, to)) in runs.iter().enumerate() {
            let next = runs.get(place + 1).map_or(span.to, |run| run.0);
            stretches.push(Stretch {
                camera: span.camera.clone(),
                from: real(*from),
                to: real(*to),
                over: span.over || *to < span.to,
                cut: *to < next,
            });
        }
    }
    stretches.sort_by(|a, b| a.from.total_cmp(&b.from));
    moments.sort_by(|a, b| b.weight.cmp(&a.weight).then(a.from.total_cmp(&b.from)));
    (stretches, moments)
}

fn holes(from: f64, to: f64, mut known: Vec<(f64, f64)>) -> Vec<(f64, f64, f64)> {
    known.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut holes = Vec::new();
    let mut at = from;
    for (starts, ends) in known.into_iter().chain([(f64::INFINITY, f64::INFINITY)]) {
        if starts > at + SLIVER && to > at + SLIVER {
            holes.push((at, to.min(starts), starts));
        }
        at = at.max(ends);
    }
    holes
}

fn shared(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.1.min(b.1) - a.0.max(b.0)).max(0.0)
}

fn pick(saved: &[Recorded], ask: &Ask, now: u64) -> Pick {
    let late = real(now) > ask.to + real(LATE);
    let mut segments: Vec<Recorded> = Vec::new();
    let mut ends = f64::NEG_INFINITY;
    let mut broken = false;
    for one in saved.iter().filter(|one| one.to > ask.from + SLIVER) {
        if !segments.is_empty() && one.from > ends + TOGETHER {
            broken = true;
            break;
        }
        ends = ends.max(one.to);
        segments.push(*one);
    }
    let Some(first) = segments.first().filter(|one| one.from < ask.to) else {
        let missing = late || !segments.is_empty();
        return if missing {
            Pick::Gone(ask.to)
        } else {
            Pick::Wait
        };
    };
    if first.from > ask.from + TOGETHER {
        return Pick::Gone(first.from);
    }
    let holding = segments.iter().find(|one| one.to >= ask.to);
    let end = holding.filter(|_| ask.over).map_or(ends, |one| one.to);
    let end = end.min(ask.limit);
    let whole = ask.over && end >= ask.to;
    if !(whole || late || broken || end - ask.from >= ask.fewest) {
        return Pick::Wait;
    }
    let exact = ask.from < first.from + WHOLE_SECOND;
    let from = ask.from.max(first.from);
    let (mut to, mut bytes, mut count) = (from, 0, 0);
    for one in &segments {
        let until = if one.to > end {
            one.from + (end - one.from).floor()
        } else {
            one.to
        };
        bytes += one.bytes;
        if until <= to || to - from >= PART {
            break;
        }
        if until - from > ask.seconds || bytes > ask.bytes {
            if count == 0 {
                return Pick::Full;
            }
            break;
        }
        (to, count) = (until, count + 1);
    }
    if count == 0 {
        return Pick::Gone(end);
    }
    segments.truncate(count);
    Pick::Take(Cut {
        from,
        to,
        exact,
        segments,
    })
}

impl Cut {
    fn begins(&self) -> f64 {
        if self.exact {
            self.segments[0].from + WHOLE_SECOND
        } else {
            self.from
        }
    }

    fn lasts(&self, place: usize) -> f64 {
        let one = self.segments[place];
        let from = if place == 0 && !self.exact {
            self.from
        } else {
            one.from
        };
        one.to.min(self.to.max(from)) - from
    }

    fn is_short(&self, film: f64) -> bool {
        let whole: f64 = (0..self.segments.len())
            .map(|place| self.lasts(place))
            .sum();
        film + SHORT < whole
    }

    fn until(&self, film: f64) -> f64 {
        let mut at = 0.0;
        for (place, one) in self.segments.iter().enumerate() {
            let lasts = self.lasts(place);
            if film + SLIVER < at + lasts {
                let clean = place > 0 && film <= at + SLIVER;
                return if clean {
                    self.segments[place - 1].to
                } else {
                    one.to
                };
            }
            at += lasts;
        }
        self.to
    }
}

impl Job {
    fn new(id: &str, footage: Footage, now: u64) -> Self {
        Self {
            id: id.into(),
            stretches: Vec::new(),
            moments: Vec::new(),
            triggers: Vec::new(),
            ended: None,
            began: now,
            takes: Vec::new(),
            gone: Vec::new(),
            unfit: Vec::new(),
            full: false,
            saved: BTreeMap::new(),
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
        (self.stretches, self.moments) = plan(incident, before, now);
        self.triggers = incident.requests.iter().map(|asked| asked.at).collect();
        self.ended = incident.ended;
    }

    fn plays(&self) -> f64 {
        self.takes.iter().map(|take| ticks(take.film.plays())).sum()
    }

    fn size(&self) -> u64 {
        self.takes.iter().map(|take| take.film.size()).sum()
    }

    fn known<'a>(&'a self, camera: &'a str) -> impl Iterator<Item = (f64, f64)> + 'a {
        let taken = self
            .takes
            .iter()
            .map(|take| (&take.camera, take.asked, take.to));
        let gone = self.gone.iter().chain(&self.unfit);
        taken
            .chain(gone.map(|(camera, from, to)| (camera, *from, *to)))
            .filter(move |(name, ..)| *name == camera)
            .map(|(_, from, to)| (from, to))
    }

    fn missing(&self, stretch: &Stretch) -> Vec<(f64, f64, f64)> {
        holes(
            stretch.from,
            stretch.to,
            self.known(&stretch.camera).collect(),
        )
    }

    fn is_cut(&self) -> bool {
        self.full || self.stretches.iter().any(|stretch| stretch.cut)
    }

    fn wanted(&self) -> Vec<Ask> {
        let first = self.takes.is_empty();
        let ask = |stretch: &Stretch, from: f64, to: f64, limit: f64, weight: u8| Ask {
            camera: stretch.camera.clone(),
            from,
            to,
            over: stretch.over || to < stretch.to,
            limit,
            fewest: if first { FEWEST_AT_FIRST } else { FEWEST },
            weight,
            seconds: real(MOST_SECONDS) - self.plays(),
            bytes: MOST_BYTES.saturating_sub(self.size()),
            saved: None,
        };
        let able = |stretch: &&Stretch| !self.refused.contains(&stretch.camera);
        let stretches = || self.stretches.iter().filter(able);
        if !self.full {
            return stretches()
                .filter_map(|stretch| {
                    let (from, to, limit) = *self.missing(stretch).first()?;
                    Some(ask(stretch, from, to, limit, 0))
                })
                .collect();
        }
        let mut wanted = Vec::new();
        for moment in &self.moments {
            for stretch in stretches().filter(|stretch| stretch.camera == moment.camera) {
                for (from, to, limit) in self.missing(stretch) {
                    let (from, to) = (from.max(moment.from), to.min(moment.to));
                    if to > from + SLIVER {
                        wanted.push(ask(stretch, from, to, limit, moment.weight));
                    }
                }
            }
        }
        wanted
    }

    fn weight(&self, take: &Take) -> u8 {
        let span = (take.from, take.to);
        let held = self.moments.iter().filter(|moment| {
            moment.camera == take.camera && shared(span, (moment.from, moment.to)) > 0.0
        });
        held.map(|moment| moment.weight).max().unwrap_or(0)
    }

    fn make_room(&mut self, weight: u8) -> bool {
        let lighter = self.takes.iter().enumerate();
        let lighter = lighter
            .map(|(place, take)| (place, self.weight(take), take.from))
            .filter(|(_, held, _)| *held < weight);
        let least = lighter.min_by(|a, b| a.1.cmp(&b.1).then(b.2.total_cmp(&a.2)));
        let Some((place, ..)) = least else {
            return false;
        };
        self.takes.remove(place);
        true
    }

    fn is_given_up(&self, now: u64) -> bool {
        let unanswered = self.failing.filter(|_| self.asked);
        unanswered.is_some_and(|since| now >= since + PATIENCE)
            || self
                .ended
                .is_some_and(|ended| now > ended.max(self.began) + GIVE_UP)
    }

    fn end(&self) -> Option<Video> {
        let lacking = !self.wanted().is_empty();
        let unread = self.lost || lacking || !self.refused.is_empty();
        if self.footage.number == 0 {
            return Some(if unread { Video::Failed } else { Video::Gone });
        }
        if self.footage.number == self.first {
            return Some(Video::Kept);
        }
        (unread || self.misses_parts(&self.footage.pieces)).then_some(Video::Partial)
    }

    fn misses_parts(&self, pieces: &[FootagePiece]) -> bool {
        let missed: f64 = if self.full {
            self.gone.iter().map(|(_, from, to)| to - from).sum()
        } else {
            let able = |stretch: &&Stretch| !self.refused.contains(&stretch.camera);
            let stretches = self.stretches.iter().filter(able);
            stretches
                .flat_map(|stretch| {
                    let known = on_clock(pieces, &stretch.camera).collect();
                    holes(stretch.from, stretch.to, known)
                })
                .map(|(from, to, _)| to - from)
                .sum()
        };
        missed > LITTLE
    }

    fn is_whole(&self) -> bool {
        let read = self.wanted().is_empty() && self.refused.is_empty();
        self.ended.is_some() && read && !self.full && !self.misses_parts(&self.pieces().0)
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

    fn covers(&self, pieces: &[FootagePiece]) -> [f64; 3] {
        let covered = |camera: &str, from: f64, to: f64| {
            let missed = holes(from, to, on_clock(pieces, camera).collect());
            to - from - missed.iter().map(|(from, to, _)| to - from).sum::<f64>()
        };
        let moments = |weight: u8| {
            let moments = self.moments.iter().filter(|moment| moment.weight == weight);
            moments
                .map(|moment| covered(&moment.camera, moment.from, moment.to))
                .sum()
        };
        let stretches = self.stretches.iter();
        let all = stretches
            .map(|stretch| covered(&stretch.camera, stretch.from, stretch.to))
            .sum();
        [moments(TRIGGER), moments(ALERT), all]
    }

    fn is_better(&self) -> bool {
        let (new, old) = (
            self.covers(&self.pieces().0),
            self.covers(&self.footage.pieces),
        );
        let first = if self.full { 0 } else { 2 };
        for (new, old) in new.iter().zip(old).skip(first) {
            if (new - old).abs() > SAME {
                return *new > old;
            }
        }
        true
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
        let growth = if self.ended.is_some() { 1 } else { GROWTH };
        if new > 0 && self.replaces() && (new >= old / growth || self.is_settled(now)) {
            return Some(Work::Join(self.join(now)));
        }
        if self.is_given_up(now) {
            return None;
        }
        let mut ask = self
            .wanted()
            .into_iter()
            .find(|ask| self.rest.get(&ask.camera).is_none_or(|until| now >= *until))?;
        let saved = self.saved.remove(&ask.camera);
        ask.saved =
            saved.filter(|saved| !matches!(pick(saved, &ask, now), Pick::Wait | Pick::Gone(_)));
        Some(Work::Look(ask))
    }

    fn pieces(&self) -> (Vec<FootagePiece>, u64) {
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
        (pieces, thousandths(at))
    }

    fn join(&mut self, now: u64) -> Join {
        self.sort();
        let (pieces, length) = self.pieces();
        let more = self.ended.is_none() || !self.is_settled(now);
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
                length,
                missing: !more && self.misses_parts(&pieces),
                pieces,
                triggers: self.triggers.clone(),
                more,
                cut: self.is_cut(),
            },
            span,
        }
    }

    fn done(&mut self, ask: Option<&Ask>, done: Done, now: u64) -> Option<String> {
        if ask.is_some() {
            self.failing = matches!(done, Done::Failed(_)).then(|| self.failing.unwrap_or(now));
        }
        if let Some(ask) = ask
            && let Some(saved) = &ask.saved
        {
            self.saved.insert(ask.camera.clone(), saved.clone());
        }
        match (ask, done) {
            (Some(ask), Done::Listed(saved)) => {
                self.saved.insert(ask.camera.clone(), saved);
            }
            (
                Some(ask),
                Done::Taken {
                    from,
                    to,
                    until,
                    film,
                },
            ) => {
                if until > to {
                    self.gone.push((ask.camera.clone(), to, until));
                }
                self.takes.push(Take {
                    camera: ask.camera.clone(),
                    asked: ask.from.min(from),
                    from,
                    to,
                    film,
                    joined: false,
                });
            }
            (Some(ask), Done::Full) => {
                if !self.full {
                    self.full = true;
                } else if !self.make_room(ask.weight) {
                    self.unfit.push((ask.camera.clone(), ask.from, ask.to));
                }
            }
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
                    missing: job.misses_parts(&job.footage.pieces),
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
    let Some(saved) = &ask.saved else {
        return match frigate::segments(client, base, &ask.camera, ask.from, ask.to).await {
            Ok(saved) => match pick(&saved, ask, now()) {
                Pick::Wait => Done::Wait,
                Pick::Gone(until) => Done::Gone(until),
                Pick::Full | Pick::Take(_) => Done::Listed(saved),
            },
            Err(err) => Done::Failed(err.to_string()),
        };
    };
    let mut cut = match pick(saved, ask, now()) {
        Pick::Wait => return Done::Wait,
        Pick::Gone(until) => return Done::Gone(until),
        Pick::Full => return Done::Full,
        Pick::Take(cut) => cut,
    };
    loop {
        let url = match clip_address(base, &ask.camera, cut.begins(), cut.to) {
            Ok(url) => url,
            Err(why) => return Done::Failed(why),
        };
        let film = match film(client, url, to.clone()).await {
            Ok(film) => film,
            Err(Unread::Gone) => return Done::Gone(cut.segments[0].to.min(ask.limit)),
            Err(Unread::Failed(why)) => return Done::Failed(why),
            Err(Unread::Refused(why)) => return Done::Refused(why),
        };
        let lasts = ticks(film.lasts());
        let short = cut.is_short(lasts);
        if short && !cut.exact {
            (cut.from, cut.exact) = (cut.segments[0].from, true);
            continue;
        }
        if film.size() > ask.bytes {
            return Done::Full;
        }
        let from = if cut.exact { cut.from } else { cut.to - lasts };
        let until = if short { cut.until(lasts) } else { cut.to };
        let to = if short {
            until.min(from + lasts)
        } else {
            cut.to
        };
        return Done::Taken {
            from,
            to,
            until,
            film,
        };
    }
}

enum Unread {
    Gone,
    Failed(String),
    Refused(String),
}

async fn film(client: &reqwest::Client, url: url::Url, to: PathBuf) -> Result<Film, Unread> {
    let clip: Arc<Clip> = match fetch_clip(client, url, to).await {
        Ok(clip) => Arc::new(clip),
        Err(Missing::Gone) => return Err(Unread::Gone),
        Err(Missing::Failed(why)) => return Err(Unread::Failed(why)),
    };
    let read = tokio::task::spawn_blocking(move || Film::read(clip)).await;
    match read {
        Ok(Ok(film)) => Ok(film),
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::UnexpectedEof => Err(Unread::Gone),
        Ok(Err(err)) => Err(Unread::Refused(format!(
            "Footage from a camera cannot be joined: {err}"
        ))),
        Err(err) => Err(Unread::Failed(err.to_string())),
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
        film::tests::{Shoot, saved, shoot, shoot_times},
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

    fn seen(all: &[Stretch]) -> Vec<(&str, i64, i64, bool)> {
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
            seen(&plan(&going, 5, AT + 40).0),
            [("gate", -5, 40, false), ("yard", 3, 35, true)]
        );
        assert_eq!(
            seen(&plan(&going, 0, AT + 900).0)[0],
            ("gate", 0, 300, true),
            "one camera does not fill the whole video"
        );
        assert!(plan(&going, 0, AT + 900).0[0].cut);
        assert!(!plan(&going, 0, AT + 40).0[0].cut);
    }

    #[test]
    fn a_trigger_without_events_still_gets_footage() {
        let cameras = ["gate".to_string(), "yard".to_string()];
        let mut beam = request("Beam");
        let mut asked = incident(|engine| engine.request(&cameras, &beam, AT, id));
        assert_eq!(plan(&asked, 5, AT + 60).0, [], "events may still come");
        asked.ended = Some(AT + 90);
        let all = plan(&asked, 5, AT + 100).0;
        assert_eq!(seen(&all), [("gate", -5, 30, true), ("yard", -5, 30, true)]);
        beam.near = vec!["yard".into()];
        let near = incident(|engine| engine.request(&cameras, &beam, AT, id));
        let all = plan(&near, 5, AT + 1).0;
        assert_eq!(seen(&all), [("yard", -5, 30, true)]);
    }

    fn recorded(all: &[(u64, u64)]) -> Vec<Recorded> {
        let real = |after: u64| real(AT + after);
        all.iter()
            .map(|(from, to)| Recorded {
                from: real(*from),
                to: real(*to),
                bytes: 1000,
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
            weight: 0,
            seconds: real(MOST_SECONDS),
            bytes: MOST_BYTES,
            saved: None,
        };
        let picked = |all: &[(u64, u64)], ask: &Ask, now| match pick(&recorded(all), ask, AT + now)
        {
            Pick::Take(cut) => Ok((cut.from, cut.to)),
            other => Err(other),
        };
        let going = ask(5, 40, false);
        assert_eq!(picked(&[], &going, 40), Err(Pick::Wait));
        assert_eq!(picked(&[(0, 10), (10, 20)], &going, 40), Err(Pick::Wait));
        let more = [(0, 10), (10, 20), (20, 30)];
        assert_eq!(picked(&more, &going, 40), Ok((at(5), at(30))));
        let over = ask(5, 25, true);
        assert_eq!(picked(&more, &over, 30), Ok((at(5), at(30))));
        assert_eq!(
            picked(&more[..2], &over, 30),
            Err(Pick::Wait),
            "the end is coming"
        );
        assert_eq!(
            picked(&more[..2], &over, 200),
            Ok((at(5), at(20))),
            "the end never came"
        );
        assert_eq!(picked(&[], &over, 200), Err(Pick::Gone(at(25))));
        let gap = [(0, 10), (30, 40)];
        assert_eq!(picked(&gap, &going, 41), Ok((at(5), at(10))));
        assert_eq!(
            picked(&gap, &ask(10, 40, false), 41),
            Err(Pick::Gone(at(30)))
        );
        let long: Vec<_> = (0..30).map(|ten| (ten * 10, ten * 10 + 10)).collect();
        let whole = ask(5, 285, true);
        assert_eq!(picked(&long, &whole, 300), Ok((at(5), at(70))), "a part");
        let tight = |seconds, bytes| Ask {
            seconds,
            bytes,
            ..whole.clone()
        };
        let little = tight(36.0, MOST_BYTES);
        assert_eq!(picked(&long, &little, 300), Ok((at(5), at(40))));
        let small = tight(real(MOST_SECONDS), 2500);
        assert_eq!(picked(&long, &small, 300), Ok((at(5), at(20))));
        for none in [tight(4.0, MOST_BYTES), tight(600.0, 999)] {
            assert_eq!(picked(&long, &none, 300), Err(Pick::Full));
        }
        let before = Ask {
            limit: at(25),
            ..over
        };
        assert_eq!(picked(&more, &before, 41), Ok((at(5), at(25))));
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
            until: to,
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
        for left in (0..4).rev() {
            let ask = reels.jobs[0].wanted().remove(0);
            assert_eq!(ask.to - ask.from, real(LONGEST));
            assert_eq!(ask.seconds, real(left + 1) * 300.0);
            reels.done(&long.id, Some(&ask), taken(&dir, &ask, 300), AT + 4500);
        }
        let ask = reels.jobs[0].wanted().remove(0);
        assert_eq!(ask.seconds, 0.0);
        for _ in 0..2 {
            reels.done(&long.id, Some(&ask), Done::Full, AT + 4500);
        }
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
                    seconds: (time(to) - time(from)).ceil() as u32,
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

        let had = |from: u64, to: u64| Footage {
            number: 3,
            length: (to - from) * 2000,
            pieces: ["gate", "yard"]
                .map(|camera| FootagePiece {
                    camera: camera.into(),
                    from: from * 1000,
                    to: to * 1000,
                    at: 0,
                    tracked: None,
                })
                .into(),
            ..Footage::default()
        };
        store.list_footage(&old.id, &had(AT, AT + 30)).unwrap();
        assert_eq!(answer(&one).0, Some(Video::Kept), "it would lose a part");
        assert_eq!(answer(&gone).0, Some(Video::Kept));
        assert_eq!(answer(&take).0, None, "made again");
        store
            .list_footage(&old.id, &had(AT - 400, AT + 50))
            .unwrap();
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

    #[derive(Clone, Copy)]
    struct Saved {
        from: u64,
        to: u64,
        good: bool,
    }

    fn tens(from: u64, to: u64) -> Vec<Saved> {
        let good = |ten: u64| Saved {
            from: ten * 10,
            to: ten * 10 + 10,
            good: true,
        };
        (from / 10..to / 10).map(good).collect()
    }

    async fn frigate_with(saved: Vec<Saved>) -> (String, UnboundedReceiver<String>) {
        server(move |line| {
            let time = |text: &str| text.parse::<f64>().unwrap() - real(AT);
            if let Some((_, query)) = line.split_once("/recordings?after=") {
                let (after, before) = query.split_once("&before=").unwrap();
                let before = before.split(' ').next().unwrap();
                let (after, before) = (time(after), time(before));
                let found = saved
                    .iter()
                    .filter(|one| real(one.to) >= after && real(one.from) <= before);
                let found: Vec<_> = found
                    .map(|one| {
                        serde_json::json!({
                            "start_time": AT + one.from,
                            "end_time": AT + one.to,
                            "segment_size": 1.0,
                        })
                    })
                    .collect();
                return serde_json::to_vec(&found).unwrap();
            }
            if line.contains("/api/events?") {
                return b"[]".to_vec();
            }
            let parts: Vec<&str> = line.split('/').collect();
            let (from, to) = (time(parts[4]), time(parts[6]));
            let mut shows = Vec::new();
            let held = |one: &&Saved| real(one.to) >= from && real(one.from) <= to;
            for one in saved.iter().filter(held) {
                if !one.good {
                    break;
                }
                let skip = (from - real(one.from)).max(0.0) as u64;
                let stop = (to - real(one.from)).min(real(one.to - one.from)) as u64;
                shows.extend((skip..stop).map(|second| AT + one.from + second));
            }
            if shows.is_empty() {
                return Vec::new();
            }
            let seconds = shows.len() as u32;
            shoot_times(&Shoot { seconds, ..GATE }, |second| shows[second as usize])
        })
        .await
    }

    fn clock_is_right(store: &Store, id: &str, footage: &Footage) {
        let movie = std::fs::read(store.footage_path(id, footage.number)).unwrap();
        let movie = String::from_utf8_lossy(&movie);
        let shown: Vec<u64> = movie
            .split("160:")
            .skip(1)
            .map(|frame| frame.split_once('.').unwrap().0.parse().unwrap())
            .collect();
        assert_eq!(shown.len() as u64 * 100, footage.length);
        for (place, shows) in shown.iter().enumerate() {
            let at = place as u64 * 100;
            let piece = footage.pieces.iter().rfind(|piece| piece.at <= at);
            let piece = piece.unwrap();
            assert_eq!((piece.from + at - piece.at) / 1000, *shows, "at {at}");
        }
    }

    fn kept(footage: &Footage) -> Vec<(u64, u64)> {
        let after = |time: u64| time / 1000 - AT;
        let pieces = footage.pieces.iter();
        pieces
            .map(|piece| (after(piece.from), after(piece.to)))
            .collect()
    }

    fn alert(engine: &mut Engine, from: u64, to: u64) {
        let name = named("gate", AT + from);
        engine.review(review(&name, "gate", Stage::New), AT + from, id);
        engine.review(review(&name, "gate", Stage::End), AT + to, id);
    }

    fn over(at: u64, fill: impl FnOnce(&mut Engine)) -> Incident {
        let mut incident = incident(fill);
        incident.ended = Some(AT + at);
        incident
    }

    async fn filmed(
        store: &Store,
        dir: &TestDir,
        incident: &Incident,
        saved: Vec<Saved>,
    ) -> (Option<Video>, Vec<String>) {
        store.save(incident).unwrap();
        let (base, mut asked) = frigate_with(saved).await;
        let mut reels = Reels::default();
        reels.ask(incident, 5, now(), store);
        make(&mut reels, &base, store, dir).await;
        let (_, answer) = reels.answers(now()).remove(0);
        for (id, footage) in reels.finished(now()) {
            store.list_footage(&id, &footage).unwrap();
        }
        let mut lines = Vec::new();
        while let Ok(line) = asked.try_recv() {
            lines.push(line.lines().next().unwrap().to_string());
        }
        (answer, lines)
    }

    fn without(mut all: Vec<Saved>, bad: &[usize]) -> Vec<Saved> {
        for place in bad {
            all[*place].good = false;
        }
        all
    }

    #[tokio::test]
    async fn a_recording_frigate_cannot_send_is_left_out_and_the_rest_is_in_its_place() {
        let one = over(160, |engine| alert(engine, 55, 145));
        for (bad, expected) in [
            (vec![5], vec![(60, 150)]),
            (vec![9], vec![(50, 90), (100, 150)]),
            (vec![14], vec![(50, 140)]),
            (vec![6, 7, 11], vec![(50, 60), (80, 110), (120, 150)]),
        ] {
            let dir = TestDir::new();
            let store = Store::open(dir.0.clone()).unwrap();
            let (answer, asked) = filmed(&store, &dir, &one, without(tens(0, 200), &bad)).await;
            let footage = store.footage(&one.id).unwrap();
            assert_eq!(kept(&footage), expected, "{bad:?}");
            clock_is_right(&store, &one.id, &footage);
            assert_eq!(answer, Some(Video::Partial));
            assert!(asked.len() < 14, "{asked:#?}");
        }
    }

    #[tokio::test]
    async fn a_video_says_when_a_part_is_missing() {
        let one = over(160, |engine| alert(engine, 55, 145));
        for (bad, missing) in [(vec![], false), (vec![9], true)] {
            let dir = TestDir::new();
            let store = Store::open(dir.0.clone()).unwrap();
            filmed(&store, &dir, &one, without(tens(0, 200), &bad)).await;
            let footage = store.footage(&one.id).unwrap();
            assert_eq!((footage.missing, footage.more), (missing, false));
        }
    }

    #[tokio::test]
    async fn a_whole_video_is_not_replaced_by_one_with_a_part_missing() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let one = over(160, |engine| alert(engine, 55, 145));
        let (answer, asked) = filmed(&store, &dir, &one, tens(0, 200)).await;
        assert_eq!(answer, None);
        assert_eq!(asked.len(), 5, "one list, two parts, two looks at events");
        let whole = store.footage(&one.id).unwrap();
        assert_eq!(kept(&whole), [(50, 150)]);
        clock_is_right(&store, &one.id, &whole);
        for bad in [vec![5], vec![9], vec![14], (5..15).collect()] {
            let (answer, _) = filmed(&store, &dir, &one, without(tens(0, 200), &bad)).await;
            assert_eq!(answer, Some(Video::Kept), "{bad:?}");
            assert_eq!(store.footage(&one.id).unwrap(), whole);
        }
        let (answer, _) = filmed(&store, &dir, &one, tens(0, 200)).await;
        assert_eq!(answer, None);
        assert!(store.footage(&one.id).unwrap().number > whole.number);
    }

    #[tokio::test]
    async fn the_moment_of_the_alert_or_alarm_is_in_the_video_of_a_busy_camera() {
        let raised = over(560, |engine| {
            let name = named("gate", AT + 40);
            engine.review(review(&name, "gate", Stage::Update), AT + 460, id);
            engine.review(review(&name, "gate", Stage::End), AT + 540, id);
        });
        let alarmed = over(600, |engine| {
            let name = named("gate", AT + 40);
            engine.review(review(&name, "gate", Stage::New), AT + 40, id);
            engine.request(&["gate".into()], &request("Beam"), AT + 460, id);
            engine.review(review(&name, "gate", Stage::End), AT + 580, id);
        });
        let followed = over(600, |engine| {
            let event = |stage, severity| ReviewEvent {
                severity,
                ..review(&named("gate", AT + 40), "gate", stage)
            };
            engine.review(event(Stage::New, Severity::Detection), AT + 40, id);
            engine.review(event(Stage::Update, Severity::Alert), AT + 460, id);
            engine.review(event(Stage::End, Severity::Alert), AT + 580, id);
        });
        let late = over(300, |engine| {
            let name = named("gate", AT + 40);
            engine.review(review(&name, "gate", Stage::Update), AT + 140, id);
            engine.review(review(&name, "gate", Stage::End), AT + 180, id);
        });
        for (one, expected, cut) in [
            (late, vec![(30, 190)], false),
            (raised, vec![(450, 550)], false),
            (alarmed, vec![(30, 340), (450, 590)], true),
            (followed, vec![(30, 340), (450, 590)], true),
        ] {
            let dir = TestDir::new();
            let store = Store::open(dir.0.clone()).unwrap();
            let (answer, _) = filmed(&store, &dir, &one, tens(0, 700)).await;
            let footage = store.footage(&one.id).unwrap();
            let near = |kept: Vec<(u64, u64)>| -> Vec<(u64, u64)> {
                let ten = |(from, to): (u64, u64)| (from / 10 * 10, to);
                kept.into_iter().map(ten).collect()
            };
            assert_eq!(near(kept(&footage)), expected);
            assert_eq!((answer, footage.cut), (None, cut));
            clock_is_right(&store, &one.id, &footage);
        }
    }

    #[tokio::test]
    async fn a_long_incident_is_asked_for_in_parts_within_the_limits() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let long = over(3200, |engine| {
            for turn in 0..10 {
                alert(engine, 30 + turn * 320, 300 + turn * 320);
            }
            engine.request(&["gate".into()], &request("Beam"), AT + 3100, id);
        });
        let (_, asked) = filmed(&store, &dir, &long, tens(0, 3300)).await;
        let footage = store.footage(&long.id).unwrap();
        assert!(footage.cut && !footage.missing && !footage.more);
        assert!(footage.length <= MOST_SECONDS * 1000, "{}", footage.length);
        assert!(footage.length > (MOST_SECONDS - 90) * 1000);
        let kept = kept(&footage);
        assert!(
            kept.iter().any(|(from, to)| *from <= 3095 && *to >= 3130),
            "{kept:?}"
        );
        for turn in 0..10 {
            let at = 30 + turn * 320;
            assert!(
                kept.iter().any(|(from, to)| *from <= at && *to > at),
                "{at}"
            );
        }
        clock_is_right(&store, &long.id, &footage);
        let clips = asked.iter().filter(|line| line.contains("/clip.mp4"));
        for clip in clips {
            let parts: Vec<&str> = clip.split('/').collect();
            let time = |text: &str| text.parse::<f64>().unwrap();
            assert!(time(parts[6]) - time(parts[4]) <= PART + 10.0, "{clip}");
        }

        let busy = over(620, |engine| {
            for turn in 0..5 {
                alert(engine, 30 + turn * 120, 145 + turn * 120);
            }
        });
        let (_, asked) = filmed(&store, &dir, &busy, tens(0, 700)).await;
        let footage = store.footage(&busy.id).unwrap();
        assert!(footage.cut, "one camera has at most 5 minutes at a time");
        let lists = asked.iter().filter(|line| line.contains("/recordings?"));
        assert!(lists.count() <= 2);
    }

    #[tokio::test]
    async fn a_restart_keeps_the_end_when_the_old_video_has_seconds_twice() {
        let dir = TestDir::new();
        let store = Store::open(dir.0.clone()).unwrap();
        let one = over(160, |engine| alert(engine, 55, 145));
        store.save(&one).unwrap();
        let twice = |from: u64, to: u64, at: u64| FootagePiece {
            camera: "gate".into(),
            from: (AT + from) * 1000,
            to: (AT + to) * 1000,
            at: at * 1000,
            tracked: None,
        };
        let old = Footage {
            number: 8,
            length: 170_000,
            pieces: vec![twice(50, 120, 0), twice(20, 120, 70)],
            more: true,
            ..Footage::default()
        };
        store.list_footage(&one.id, &old).unwrap();
        let (base, _asked) = frigate_with(tens(0, 200)).await;
        let mut reels = Reels::default();
        reels.follow(&one, 5, now(), &store);
        make(&mut reels, &base, &store, &dir).await;
        assert_eq!(kept(&store.footage(&one.id).unwrap()), [(50, 150)]);
    }

    #[test]
    fn a_part_does_not_bring_the_end_of_the_recording_before_it() {
        let saved =
            [(193.0, 203.6), (203.0, 213.4)].map(|(from, to)| Recorded { from, to, bytes: 0 });
        let ask = Ask {
            camera: "gate".into(),
            from: 203.6,
            to: 213.0,
            over: true,
            limit: f64::INFINITY,
            fewest: FEWEST,
            weight: 0,
            seconds: 60.0,
            bytes: MOST_BYTES,
            saved: None,
        };
        let Pick::Take(cut) = pick(&saved, &ask, 300) else {
            panic!("it is saved");
        };
        assert_eq!((cut.from, cut.to), (203.6, 213.4));
        let after = cut.begins() - saved[1].from;
        assert!(cut.begins() > saved[0].to && after < 1.0, "{after}");
    }
}
