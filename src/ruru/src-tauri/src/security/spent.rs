use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Write},
    mem,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{
        Mutex, MutexGuard, OnceLock, PoisonError,
        mpsc::{Receiver, SyncSender, TrySendError, sync_channel},
    },
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    IncidentCost,
    config::Files,
    store::{random_hex, valid_id},
};
use crate::host_controls::write_private;

const RECORD: &str = "calls.jsonl";
const LONGEST: u64 = 64 * 1024;
// The tests run side by side and share one queue, which together they can fill.
const WAITING: usize = if cfg!(test) { 64 * 1024 } else { 1024 };
const WHOLE: u32 = 0o600;
const SHORT: u32 = 0o700;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Tokens {
    input: u64,
    cached: u64,
    cache_written: u64,
    output: u64,
    pub cost: Option<f64>,
    #[serde(default)]
    pub partial: bool,
}

impl Tokens {
    pub fn unknown() -> Self {
        Self::default().so_far()
    }

    pub fn all(&self) -> u64 {
        [self.input, self.cached, self.cache_written, self.output]
            .into_iter()
            .fold(0, u64::saturating_add)
    }

    pub fn so_far(self) -> Self {
        Self {
            partial: true,
            ..self
        }
    }

    fn add(&mut self, more: &Self) {
        for (sum, more) in [
            (&mut self.input, more.input),
            (&mut self.cached, more.cached),
            (&mut self.cache_written, more.cache_written),
            (&mut self.output, more.output),
        ] {
            *sum = sum.saturating_add(more);
        }
        if let Some(more) = more.cost {
            self.cost = Some(self.cost.unwrap_or_default() + more);
        }
        self.partial |= more.partial;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Purpose {
    Look,
    Report,
    Check,
    Edit,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
struct About {
    purpose: Purpose,
    model: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Total {
    questions: usize,
    unpriced: usize,
    #[serde(flatten)]
    tokens: Tokens,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "line", rename_all = "lowercase")]
enum Line {
    Begun,
    Missed,
    Asked {
        id: String,
        #[serde(flatten)]
        about: About,
    },
    Answered {
        id: String,
        #[serde(flatten)]
        about: About,
        #[serde(flatten)]
        tokens: Tokens,
    },
    Total {
        #[serde(flatten)]
        about: About,
        #[serde(flatten)]
        total: Total,
    },
}

#[derive(Default)]
struct Record {
    begun: bool,
    missed: bool,
    asking: BTreeMap<String, About>,
    totals: BTreeMap<About, Total>,
}

impl Record {
    fn load(path: &Path) -> io::Result<Self> {
        let mut record = Self::read(&fs::read(path)?);
        record.missed |= fs::metadata(path)?.permissions().mode() & 0o777 == SHORT;
        Ok(record)
    }

    fn read(bytes: &[u8]) -> Self {
        let mut record = Self::default();
        for line in bytes.split(|byte| *byte == b'\n') {
            if !line.is_empty() {
                match serde_json::from_slice(line) {
                    Ok(line) => record.add(line),
                    Err(_) => record.missed = true,
                }
            }
        }
        record
    }

    fn add(&mut self, line: Line) {
        match line {
            Line::Begun => self.begun = true,
            Line::Missed => self.missed = true,
            Line::Asked { id, about } => {
                self.asking.insert(id, about);
            }
            Line::Answered { id, about, tokens } => {
                self.missed |= self.asking.remove(&id).is_none();
                let total = self.totals.entry(about).or_default();
                total.questions += 1;
                total.unpriced += usize::from(tokens.all() > 0 && tokens.cost.is_none());
                total.tokens.add(&tokens);
            }
            Line::Total { about, total } => {
                let sum = self.totals.entry(about).or_default();
                sum.questions += total.questions;
                sum.unpriced += total.unpriced;
                sum.tokens.add(&total.tokens);
            }
        }
    }

    fn folded(self) -> Vec<Line> {
        let mut lines = Vec::new();
        if self.begun {
            lines.push(Line::Begun);
        }
        if self.missed {
            lines.push(Line::Missed);
        }
        let totals = self.totals.into_iter();
        lines.extend(totals.map(|(about, total)| Line::Total { about, total }));
        let asking = self.asking.into_iter();
        lines.extend(asking.map(|(id, about)| Line::Asked { id, about }));
        lines
    }

    fn cost(&self) -> IncidentCost {
        let mut all = Total::default();
        for total in self.totals.values() {
            all.questions += total.questions;
            all.unpriced += total.unpriced;
            all.tokens.add(&total.tokens);
        }
        IncidentCost {
            recorded: true,
            cost: all.tokens.cost,
            tokens: all.tokens.all(),
            at_least: !self.begun
                || self.missed
                || !self.asking.is_empty()
                || all.tokens.partial
                || (all.tokens.cost.is_some() && all.unpriced > 0),
            questions: all.questions + self.asking.len(),
        }
    }
}

fn written(lines: &[Line]) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    for line in lines {
        bytes.push(b'\n');
        serde_json::to_writer(&mut bytes, line)?;
    }
    Ok(bytes)
}

fn append(folder: &Path, line: Line) -> io::Result<()> {
    #[cfg(test)]
    tests::fail_if_told(folder)?;
    let path = folder.join(RECORD);
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(WHOLE)
        .open(&path)?;
    file.write_all(&written(&[line])?)?;
    if let Err(err) = fold(&path) {
        eprintln!("Ruru security agent: could not add up what the AI used: {err}");
    }
    Ok(())
}

fn fold(path: &Path) -> io::Result<()> {
    if fs::metadata(path)?.len() <= LONGEST {
        return Ok(());
    }
    write_private(path, &written(&Record::load(path)?.folded())?)
}

fn mark_short(folder: &Path) -> io::Result<()> {
    let path = folder.join(RECORD);
    #[cfg(test)]
    tests::fail_if_told(&path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(SHORT))
}

fn short() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    static FOLDERS: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
    FOLDERS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn gone(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::NotFound
}

enum Job {
    Keep(PathBuf, Line),
    Flush(SyncSender<()>),
}

fn work(jobs: &Receiver<Job>) {
    while let Ok(job) = jobs.recv() {
        let mut flushed = None;
        match job {
            Job::Keep(folder, line) => {
                if let Err(err) = append(&folder, line)
                    && !gone(&err)
                {
                    eprintln!("Ruru security agent: could not save what the AI used: {err}");
                    short().insert(folder);
                }
            }
            Job::Flush(done) => flushed = Some(done),
        }
        let waiting = mem::take(&mut *short());
        for folder in waiting {
            if mark_short(&folder).is_err_and(|err| !gone(&err)) {
                short().insert(folder);
            }
        }
        if let Some(done) = flushed {
            let _ = done.try_send(());
        }
    }
}

fn hand_over(jobs: &SyncSender<Job>, job: Job) {
    if let Err(TrySendError::Full(Job::Keep(folder, _))) = jobs.try_send(job) {
        short().insert(folder);
    }
}

fn queue(job: Job) {
    static JOBS: OnceLock<Option<SyncSender<Job>>> = OnceLock::new();
    let jobs = JOBS.get_or_init(|| {
        let (jobs, waiting) = sync_channel(WAITING);
        let worker = thread::Builder::new().name("ai-cost".into());
        match worker.spawn(move || work(&waiting)) {
            Ok(_) => Some(jobs),
            Err(err) => {
                eprintln!("Ruru security agent: cannot save what the AI uses: {err}");
                None
            }
        }
    });
    if let Some(jobs) = jobs {
        hand_over(jobs, job);
    }
}

pub fn flush(limit: Duration) -> bool {
    let (done, flushed) = sync_channel(1);
    queue(Job::Flush(done));
    flushed.recv_timeout(limit).is_ok()
}

pub fn begin(folder: PathBuf) {
    queue(Job::Keep(folder, Line::Begun));
}

#[derive(Clone)]
pub struct Bill {
    folder: PathBuf,
    purpose: Purpose,
}

pub struct Asked {
    folder: PathBuf,
    id: String,
    about: About,
    pub used: Tokens,
}

impl Bill {
    pub fn to(files: &Files, incident: &str, purpose: Purpose) -> Self {
        Self {
            folder: files.incidents().join(incident),
            purpose,
        }
    }

    pub fn asked(&self, model: String) -> Asked {
        let asked = Asked {
            folder: self.folder.clone(),
            id: random_hex(8).unwrap_or_else(|_| crate::settings::new_device_id()),
            about: About {
                purpose: self.purpose,
                model,
            },
            used: Tokens::default(),
        };
        let line = Line::Asked {
            id: asked.id.clone(),
            about: asked.about.clone(),
        };
        queue(Job::Keep(self.folder.clone(), line));
        asked
    }
}

impl Drop for Asked {
    fn drop(&mut self) {
        let line = Line::Answered {
            id: mem::take(&mut self.id),
            about: self.about.clone(),
            tokens: self.used,
        };
        queue(Job::Keep(mem::take(&mut self.folder), line));
    }
}

fn dollars(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|cost| cost.is_finite() && *cost >= 0.0)
}

pub fn chat(usage: &Value, priced: bool) -> Option<Tokens> {
    let prompt = usage["prompt_tokens"].as_u64();
    let output = usage["completion_tokens"].as_u64();
    let partial = prompt.is_none() || output.is_none();
    prompt.or(output)?;
    let prompt = prompt.unwrap_or_default();
    let part = |name: &str| {
        usage["prompt_tokens_details"][name]
            .as_u64()
            .unwrap_or_default()
    };
    let cached = part("cached_tokens").min(prompt);
    let cache_written = part("cache_write_tokens").min(prompt - cached);
    let own_key = usage["is_byok"] == true;
    let cost = dollars(&usage["cost"]).filter(|_| priced);
    Some(Tokens {
        input: prompt - cached - cache_written,
        cached,
        cache_written,
        output: output.unwrap_or_default(),
        cost: if own_key {
            cost.zip(dollars(&usage["cost_details"]["upstream_inference_cost"]))
                .map(|(fee, model)| fee + model)
        } else {
            cost
        },
        partial,
    })
}

pub fn claude(result: &Value) -> Option<Tokens> {
    let models = result["modelUsage"].as_object()?;
    let sum = |name: &str| {
        models
            .values()
            .filter_map(|model| model[name].as_u64())
            .fold(0, u64::saturating_add)
    };
    let priced = models.values().all(|model| model["costBasis"] != "unknown");
    let tokens = Tokens {
        input: sum("inputTokens"),
        cached: sum("cacheReadInputTokens"),
        cache_written: sum("cacheCreationInputTokens"),
        output: sum("outputTokens"),
        cost: dollars(&result["total_cost_usd"]).filter(|_| priced),
        partial: models.values().any(|model| {
            ["inputTokens", "outputTokens"]
                .iter()
                .any(|half| !model[*half].is_u64())
        }),
    };
    (tokens.all() > 0 || tokens.partial).then_some(tokens)
}

pub fn cost(files: &Files, id: &str) -> Result<IncidentCost, String> {
    #[cfg(test)]
    tests::settle();
    let folder = files.incidents().join(id);
    if !valid_id(id) || !folder.is_dir() {
        return Err("That incident is no longer here.".into());
    }
    match Record::load(&folder.join(RECORD)) {
        Ok(record) => Ok(record.cost()),
        Err(err) if gone(&err) => Ok(IncidentCost::default()),
        Err(err) => Err(format!("What the AI cost could not be read: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::security::{
        report::tests::incident,
        store::{Store, TestDir},
    };

    static FULL: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

    fn full(folder: &Path, full: bool) {
        settle();
        let mut folders = FULL.lock().unwrap_or_else(PoisonError::into_inner);
        if full {
            folders.insert(folder.into());
        } else {
            folders.remove(folder);
        }
    }

    pub fn fail_if_told(folder: &Path) -> io::Result<()> {
        let folders = FULL.lock().unwrap_or_else(PoisonError::into_inner);
        if folders.contains(folder) {
            return Err(io::ErrorKind::StorageFull.into());
        }
        Ok(())
    }

    pub fn settle() {
        assert!(flush(Duration::from_secs(20)));
    }

    fn begun() -> (TestDir, Files, Store) {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let store = Store::open(files.incidents()).unwrap();
        store.save(&incident()).unwrap();
        (dir, files, store)
    }

    fn answer(mut asked: Asked, used: Tokens) {
        asked.used = used;
    }

    fn ask(files: &Files, used: Tokens) {
        let bill = Bill::to(files, "1000-ab", Purpose::Look);
        answer(bill.asked("AI".into()), used);
    }

    fn tokens(input: u64, output: u64, cost: Option<f64>) -> Tokens {
        Tokens {
            input,
            output,
            cost,
            ..Tokens::default()
        }
    }

    #[test]
    fn cached_input_counts_once_in_each_ai_s_own_words() {
        let usage = json!({
            "prompt_tokens": 1000, "completion_tokens": 50, "total_tokens": 1050,
            "prompt_tokens_details": { "cached_tokens": 600, "cache_write_tokens": 300 },
            "completion_tokens_details": { "reasoning_tokens": 40 },
            "cost": 0.02, "is_byok": false,
            "cost_details": { "upstream_inference_cost": 0.019 },
        });
        let read = chat(&usage, true).unwrap();
        assert_eq!(
            (read.input, read.cached, read.cache_written),
            (100, 600, 300)
        );
        assert_eq!((read.all(), read.cost), (1050, Some(0.02)));
        assert_eq!(chat(&usage, false).unwrap().cost, None);
        let mut own_key = usage.clone();
        own_key["is_byok"] = true.into();
        own_key["cost"] = 0.5.into();
        own_key["cost_details"]["upstream_inference_cost"] = 10.into();
        assert_eq!(chat(&own_key, true).unwrap().cost, Some(10.5));
        own_key["cost_details"] = Value::Null;
        assert_eq!(chat(&own_key, true).unwrap().cost, None);
        let bare = json!({ "prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10 });
        assert_eq!(chat(&bare, false).unwrap().all(), 10);
        assert!(chat(&json!({}), true).is_none() && chat(&Value::Null, true).is_none());

        let model = |basis: &str| {
            json!({
                "inputTokens": 100, "outputTokens": 50, "thinkingTokens": 40,
                "cacheReadInputTokens": 600, "cacheCreationInputTokens": 300,
                "costUSD": 0.01, "costBasis": basis,
            })
        };
        let result = |second: &str| {
            json!({
                "type": "result", "total_cost_usd": 0.02,
                "usage": { "input_tokens": 1, "output_tokens": 1 },
                "modelUsage": { "eyes-1": model("list"), "eyes-2": model(second) },
            })
        };
        let read = claude(&result("managed")).unwrap();
        assert_eq!((read.input, read.cached, read.output), (200, 1200, 100));
        assert_eq!((read.all(), read.cost), (2100, Some(0.02)));
        assert_eq!(claude(&result("unknown")).unwrap().cost, None);
        for empty in [json!({ "modelUsage": {} }), json!({}), Value::Null] {
            assert!(claude(&empty).is_none());
        }
    }

    #[test]
    fn an_incident_s_questions_are_added_up() {
        let (_dir, files, _) = begun();
        let none = cost(&files, "1000-ab").unwrap();
        assert!(none.recorded && !none.at_least && none.cost.is_none());
        assert_eq!((none.tokens, none.questions), (0, 0));
        ask(&files, tokens(1000, 20, Some(0.25)));
        ask(&files, tokens(2000, 30, Some(0.5)));
        ask(&files, Tokens::default());
        let all = cost(&files, "1000-ab").unwrap();
        assert_eq!((all.cost, all.tokens, all.questions), (Some(0.75), 3050, 3));
        assert!(!all.at_least, "a refused question costs nothing");
        ask(&files, tokens(10, 0, None));
        let mixed = cost(&files, "1000-ab").unwrap();
        assert_eq!((mixed.cost, mixed.tokens), (Some(0.75), 3060));
        assert!(mixed.at_least, "one had no price");
        let mode = |path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(files.incidents().join("1000-ab").join(RECORD)), 0o600);
    }

    #[test]
    fn tokens_without_a_price_are_the_whole_answer() {
        let (_dir, files, _) = begun();
        ask(&files, tokens(1000, 20, None));
        let cost = cost(&files, "1000-ab").unwrap();
        assert_eq!((cost.cost, cost.tokens, cost.at_least), (None, 1020, false));
    }

    #[test]
    fn a_question_cut_off_or_a_torn_line_makes_it_at_least() {
        let (_dir, files, _) = begun();
        ask(&files, tokens(1000, 20, Some(0.25)));
        ask(&files, Tokens::unknown());
        let cut = cost(&files, "1000-ab").unwrap();
        assert_eq!(
            (cut.cost, cut.at_least, cut.questions),
            (Some(0.25), true, 2)
        );

        let (_dir, files, _) = begun();
        ask(&files, tokens(1000, 20, Some(0.25)));
        let record = files.incidents().join("1000-ab").join(RECORD);
        settle();
        let mut torn = fs::read(&record).unwrap();
        torn.extend_from_slice(b"\n{\"line\":\"ask");
        fs::write(&record, torn).unwrap();
        let torn = cost(&files, "1000-ab").unwrap();
        assert_eq!((torn.cost, torn.at_least), (Some(0.25), true));
    }

    #[test]
    fn an_incident_from_before_is_not_recorded_and_one_going_on_is_at_least() {
        let (_dir, files, _) = begun();
        settle();
        fs::remove_file(files.incidents().join("1000-ab").join(RECORD)).unwrap();
        assert_eq!(cost(&files, "1000-ab").unwrap(), IncidentCost::default());
        ask(&files, tokens(1000, 20, Some(0.25)));
        let rest = cost(&files, "1000-ab").unwrap();
        assert!(rest.recorded && rest.at_least);
    }

    #[test]
    fn questions_at_the_same_time_keep_their_own_lines() {
        let (_dir, files, _) = begun();
        std::thread::scope(|scope| {
            for _ in 0..3 {
                scope.spawn(|| (0..100).for_each(|_| ask(&files, tokens(10, 1, Some(0.5)))));
            }
        });
        let all = cost(&files, "1000-ab").unwrap();
        assert_eq!((all.cost, all.tokens), (Some(150.0), 3300));
        assert_eq!((all.questions, all.at_least), (300, false));
    }

    #[test]
    fn a_deleted_incident_takes_its_record_along_and_a_late_answer_leaves_none() {
        let (_dir, files, _) = begun();
        let bill = Bill::to(&files, "1000-ab", Purpose::Report);
        let asked = bill.asked("AI".into());
        crate::security::library::delete(&files, "1000-ab").unwrap();
        answer(asked, tokens(10, 1, None));
        bill.asked("AI".into());
        settle();
        assert!(!files.incidents().join("1000-ab").exists());
        for id in ["1000-ab", "../1000-ab", ""] {
            assert!(cost(&files, id).is_err(), "{id}");
        }
    }

    #[test]
    fn half_a_usage_is_at_least_and_never_nothing() {
        let half = |usage: Value| chat(&usage, true).map(|t| (t.all(), t.partial));
        assert_eq!(half(json!({ "prompt_tokens": 7 })), Some((7, true)));
        assert_eq!(half(json!({ "completion_tokens": 3 })), Some((3, true)));
        assert_eq!(
            half(json!({ "prompt_tokens": 0, "completion_tokens": null })),
            Some((0, true))
        );
        let whole = json!({ "prompt_tokens": 7, "completion_tokens": 3 });
        assert_eq!(half(whole), Some((10, false)));
        for (model, all) in [
            (json!({ "inputTokens": 7 }), 7),
            (json!({ "outputTokens": 3 }), 3),
            (json!({}), 0),
        ] {
            let read = claude(&json!({ "modelUsage": { "eyes-1": model } })).unwrap();
            assert_eq!((read.all(), read.partial), (all, true));
        }

        let (_dir, files, _) = begun();
        let half = chat(&json!({ "prompt_tokens": 7, "cost": 0.5 }), true).unwrap();
        ask(&files, half);
        let cost = cost(&files, "1000-ab").unwrap();
        assert_eq!(
            (cost.cost, cost.tokens, cost.at_least),
            (Some(0.5), 7, true)
        );
    }

    #[test]
    fn a_disk_that_takes_no_record_still_takes_the_incident_its_pictures_and_report() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let store = Store::open(files.incidents()).unwrap();
        for id in ["1000-ab", "2000-ab", "3000-ab"] {
            full(&files.incidents().join(id), true);
        }
        store.save(&incident()).unwrap();
        store.save_still("2000-ab", b"picture").unwrap();
        let mut report = crate::security::report::tests::finished();
        report.id = "3000-ab".into();
        store.begin_report(&report).unwrap();
        assert!(!cost(&files, "1000-ab").unwrap().recorded);
        full(&files.incidents().join("1000-ab"), false);
        ask(&files, tokens(10, 1, Some(0.5)));
        let cost = cost(&files, "1000-ab").unwrap();
        assert_eq!((cost.cost, cost.at_least), (Some(0.5), true));
    }

    #[test]
    fn an_answer_counts_when_the_line_before_its_question_was_lost() {
        let (_dir, files, _) = begun();
        let folder = files.incidents().join("1000-ab");
        full(&folder, true);
        let asked = Bill::to(&files, "1000-ab", Purpose::Look).asked("AI".into());
        full(&folder, false);
        answer(asked, tokens(10, 1, Some(0.5)));
        let known = cost(&files, "1000-ab").unwrap();
        assert_eq!((known.cost, known.tokens), (Some(0.5), 11));
        assert_eq!((known.questions, known.at_least), (1, true));

        let (_dir, files, _) = begun();
        let folder = files.incidents().join("1000-ab");
        full(&folder, true);
        ask(&files, tokens(10, 1, Some(0.5)));
        full(&folder, false);
        ask(&files, tokens(10, 1, Some(0.5)));
        let known = cost(&files, "1000-ab").unwrap();
        assert_eq!((known.cost, known.questions), (Some(0.5), 1));
        assert!(known.at_least, "a whole question was lost");
    }

    #[test]
    fn a_lost_line_is_told_even_when_it_was_the_last() {
        let (_dir, files, _) = begun();
        let folder = files.incidents().join("1000-ab");
        full(&folder, true);
        ask(&files, tokens(10, 1, Some(0.5)));
        let lost = cost(&files, "1000-ab").unwrap();
        assert_eq!((lost.tokens, lost.at_least), (0, true), "a full disk");

        let (_dir, files, _) = begun();
        let folder = files.incidents().join("1000-ab");
        ask(&files, tokens(10, 1, Some(0.5)));
        full(&folder, true);
        full(&folder.join(RECORD), true);
        ask(&files, tokens(10, 1, Some(0.5)));
        full(&folder, false);
        full(&folder.join(RECORD), false);
        let lost = cost(&files, "1000-ab").unwrap();
        assert_eq!((lost.cost, lost.at_least), (Some(0.5), true), "told later");
        for _ in 0..10 {
            (0..50).for_each(|_| ask(&files, tokens(10, 1, Some(0.5))));
            settle();
        }
        let folded = cost(&files, "1000-ab").unwrap();
        assert_eq!((folded.cost, folded.at_least), (Some(250.5), true));
        let mode = fs::metadata(folder.join(RECORD)).unwrap().permissions();
        assert_eq!(mode.mode() & 0o777, WHOLE, "folded");
    }

    #[test]
    fn a_line_that_no_longer_fits_in_the_queue_is_dropped_and_told() {
        let (_dir, files, _) = begun();
        let folder = files.incidents().join("1000-ab");
        let (jobs, _waiting) = sync_channel(1);
        hand_over(&jobs, Job::Keep(folder.clone(), Line::Begun));
        assert!(!cost(&files, "1000-ab").unwrap().at_least);
        hand_over(&jobs, Job::Keep(folder, Line::Begun));
        assert!(cost(&files, "1000-ab").unwrap().at_least);
    }

    #[test]
    fn a_long_incident_s_record_stays_small_and_adds_up_the_same() {
        let (_dir, files, _) = begun();
        let record = files.incidents().join("1000-ab").join(RECORD);
        let bill = |purpose| Bill::to(&files, "1000-ab", purpose);
        let slow = bill(Purpose::Report).asked("slow".into());
        std::thread::scope(|scope| {
            for (purpose, model) in [
                (Purpose::Look, "one"),
                (Purpose::Look, "two"),
                (Purpose::Check, "one"),
            ] {
                let bill = bill(purpose);
                scope.spawn(move || {
                    for _ in 0..20 {
                        for _ in 0..50 {
                            answer(bill.asked(model.into()), tokens(10, 1, Some(0.5)));
                        }
                        settle();
                    }
                });
            }
        });
        let before = cost(&files, "1000-ab").unwrap();
        assert_eq!((before.cost, before.tokens), (Some(1500.0), 33_000));
        assert_eq!((before.questions, before.at_least), (3001, true));
        assert!(fs::metadata(&record).unwrap().len() <= 65_536);
        answer(slow, tokens(5, 5, Some(1.0)));
        let after = cost(&files, "1000-ab").unwrap();
        assert_eq!((after.cost, after.tokens), (Some(1501.0), 33_010));
        assert_eq!((after.questions, after.at_least), (3001, false));
        let mode = fs::metadata(&record).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn folding_keeps_what_is_still_being_asked_and_what_is_not_known() {
        let about = |purpose| About {
            purpose,
            model: "AI".into(),
        };
        let asked = |id: &str| Line::Asked {
            id: id.into(),
            about: about(Purpose::Look),
        };
        let answered = |id: &str, cost, partial| Line::Answered {
            id: id.into(),
            about: about(Purpose::Look),
            tokens: Tokens {
                input: 10,
                cost,
                partial,
                ..Tokens::default()
            },
        };
        let all = |record: &Record| {
            let cost = record.cost();
            (cost.cost, cost.tokens, cost.questions, cost.at_least)
        };
        for (lines, open) in [
            (vec![Line::Begun], 0),
            (vec![asked("a")], 1),
            (vec![Line::Begun, asked("a")], 1),
            (vec![Line::Begun, asked("a"), answered("a", None, false)], 0),
            (
                vec![Line::Begun, asked("a"), answered("a", Some(1.0), true)],
                0,
            ),
            (vec![Line::Begun, answered("a", Some(1.0), false)], 0),
            (vec![Line::Begun, Line::Missed, asked("b")], 1),
        ] {
            let before = Record::read(&written(&lines).unwrap());
            let told = all(&before);
            let after = Record::read(&written(&before.folded()).unwrap());
            assert_eq!((all(&after), after.asking.len()), (told, open));
            let again = Record::read(&written(&after.folded()).unwrap());
            assert_eq!(all(&again), told);
        }
    }

    #[test]
    fn a_stop_while_folding_leaves_the_record_as_it_was() {
        let (_dir, files, _) = begun();
        ask(&files, tokens(10, 1, Some(0.5)));
        settle();
        let folder = files.incidents().join("1000-ab");
        fs::write(folder.join("calls.new"), b"{\"line\":\"beg").unwrap();
        let whole = cost(&files, "1000-ab").unwrap();
        assert_eq!((whole.cost, whole.at_least), (Some(0.5), false));
        for _ in 0..10 {
            (0..50).for_each(|_| ask(&files, tokens(10, 1, Some(0.5))));
            settle();
        }
        let folded = cost(&files, "1000-ab").unwrap();
        assert_eq!((folded.cost, folded.at_least), (Some(250.5), false));
        assert!(!folder.join("calls.new").exists());
    }

    #[test]
    fn a_stalled_disk_holds_up_no_question_and_no_answer() {
        let (_dir, files, _) = begun();
        settle();
        let record = files.incidents().join("1000-ab").join(RECORD);
        fs::remove_file(&record).unwrap();
        let made = std::process::Command::new("mkfifo").arg(&record).status();
        assert!(made.unwrap().success());
        let (done, waited) = sync_channel(1);
        let asking = files.clone();
        let asker = thread::spawn(move || {
            ask(&asking, tokens(10, 1, Some(0.5)));
            let _ = done.send(());
        });
        let free = waited.recv_timeout(Duration::from_secs(2)).is_ok();
        let stuck = !flush(Duration::from_millis(50));
        let mut stalled = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&record)
            .unwrap();
        asker.join().unwrap();
        settle();
        let mut kept = vec![0; 4096];
        let length = io::Read::read(&mut stalled, &mut kept).unwrap();
        let kept = Record::read(&kept[..length]);
        assert!(free, "the question waited for the disk");
        assert!(stuck, "a stop waits only so long");
        assert_eq!(
            (kept.missed, kept.cost().cost),
            (false, Some(0.5)),
            "in order"
        );
    }
}
