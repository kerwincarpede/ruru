//! The short messages Gotify gets while Ruru has an address a browser can
//! open: two to four sentences with one picture. Everything else is in the
//! incident they open.

use super::{
    Confidence,
    assess::{level, local},
    incident::{Assessed, Incident, Still},
    report::Report,
};
use crate::mqtt::discovery::camera_label;

/// The most characters in a message, apart from its title.
pub const LIMIT: usize = 300;
/// The most sentences.
const SENTENCES: usize = 4;
/// The most characters of the AI's doubt, so the summary keeps some room.
const DOUBT: usize = 110;
/// The most characters in a title.
const TITLE: usize = 100;
/// How many cameras a message names before it counts the rest.
const NAMED: usize = 3;
/// The least room worth filling with the AI's words.
const ROOM: usize = 20;

/// What the agent knows when messages are brief.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Brief {
    /// How many cameras Frigate has.
    pub cameras: usize,
    /// An AI looks at the pictures.
    pub ai: bool,
    /// Reports go to Gotify, so the end waits for its report.
    pub report: bool,
}

/// One message, before it is written down.
#[derive(Debug, PartialEq, Eq)]
pub struct Words {
    pub title: String,
    pub body: String,
    /// The token of its picture.
    pub picture: Option<String>,
}

fn words(title: String, body: String, picture: Option<&Still>) -> Words {
    Words {
        title: clip(&title, TITLE),
        body,
        picture: picture.map(|still| still.token.clone()),
    }
}

/// `text` in at most `most` characters, cut between words.
fn clip(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.into();
    }
    let cut: String = text.chars().take(most.saturating_sub(1)).collect();
    let end = cut.rfind(' ').unwrap_or(cut.len());
    format!("{}…", cut[..end].trim_end_matches([' ', ',', ';', ':']))
}

/// The sentences of `text`, each with its full stop.
fn sentences(text: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    for word in text.split_whitespace() {
        let last = out.last_mut().expect("never empty");
        if !last.is_empty() {
            last.push(' ');
        }
        last.push_str(word);
        if word.ends_with(['.', '!', '?']) {
            out.push(String::new());
        }
    }
    out.retain(|sentence| !sentence.is_empty());
    if let Some(last) = out.last_mut()
        && !last.ends_with(['.', '!', '?', '…'])
    {
        last.push('.');
    }
    out
}

/// As many whole sentences of `text` as fit, or the start of the first.
fn fit(text: &str, room: usize, most: usize) -> String {
    let mut out = String::new();
    for sentence in sentences(text).into_iter().take(most) {
        if out.is_empty() {
            if room < ROOM {
                break;
            }
            out = clip(&sentence, room);
        } else if out.chars().count() + 1 + sentence.chars().count() <= room {
            out.push(' ');
            out.push_str(&sentence);
        } else {
            break;
        }
    }
    out
}

/// A message of `lead`, then as much of `prose` as fits, then `tail`. The
/// last two may be empty.
fn body(lead: &str, prose: &str, tail: &[&str]) -> String {
    let fixed: Vec<&str> = [lead]
        .into_iter()
        .chain(tail.iter().copied())
        .filter(|part| !part.is_empty())
        .collect();
    let used: usize = fixed.iter().map(|part| part.chars().count() + 1).sum();
    let prose = fit(
        prose,
        LIMIT.saturating_sub(used),
        SENTENCES.saturating_sub(fixed.len()),
    );
    let all: Vec<&str> = [lead, &prose]
        .into_iter()
        .chain(tail.iter().copied())
        .filter(|part| !part.is_empty())
        .collect();
    clip(&all.join(" "), LIMIT)
}

/// `text` as it reads inside a sentence. A name in capitals stays.
fn inside(text: &str) -> String {
    let mut chars = text.chars();
    match (chars.next(), chars.clone().next()) {
        (Some(first), second) if !second.is_some_and(char::is_uppercase) => {
            first.to_lowercase().chain(chars).collect()
        }
        _ => text.into(),
    }
}

/// `text` as it starts a line.
pub fn outside(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

fn list(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}

fn on(cameras: &[String]) -> String {
    let mut names: Vec<String> = cameras
        .iter()
        .take(NAMED)
        .map(|camera| clip(&camera_label(camera), 40))
        .collect();
    if cameras.len() > NAMED {
        names.push(format!("{} more", cameras.len() - NAMED));
    }
    list(&names)
}

fn at(time: u64) -> String {
    local(time, "%H:%M")
}

fn minutes(seconds: u64) -> String {
    const NUMBERS: [&str; 10] = [
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    ];
    match seconds / 60 {
        0 => "moments".into(),
        1 => "one minute".into(),
        count => usize::try_from(count - 1)
            .ok()
            .and_then(|index| NUMBERS.get(index))
            .map_or_else(
                || format!("{count} minutes"),
                |word| format!("{word} minutes"),
            ),
    }
}

/// What the facts alone say happened: "Person at the front gate".
pub fn facts(incident: &Incident) -> String {
    if let Some(reason) = incident.reasons.first() {
        return outside(reason);
    }
    let mut objects: Vec<String> = incident
        .objects
        .iter()
        .map(|object| inside(&camera_label(object)))
        .collect();
    // People matter most.
    objects.sort_by_key(|object| object != "person");
    objects.truncate(NAMED);
    let who = if objects.is_empty() {
        "Activity".into()
    } else {
        outside(&list(&objects))
    };
    let place = incident.cameras.first().map(|camera| camera_label(camera));
    match place {
        Some(place) => format!("{who} at the {}", inside(&place)),
        None => who,
    }
}

/// The first alert. `alone` when Frigate reports nothing on other cameras.
pub fn start(incident: &Incident, brief: Brief, alone: bool) -> Words {
    let seen = if incident.objects.is_empty() {
        "Started"
    } else {
        "Seen"
    };
    let lead = format!(
        "{seen} at {} on {}.",
        at(incident.started),
        on(&incident.cameras)
    );
    let others = if !alone || incident.cameras.len() != 1 || brief.cameras < 2 {
        ""
    } else if incident.objects.contains("person") {
        "Nobody else is on the other cameras."
    } else {
        "Nothing else is on the other cameras."
    };
    let first = incident.cameras.first();
    let picture = first
        .and_then(|camera| incident.stills.iter().find(|s| s.camera == *camera))
        .or(incident.stills.first());
    let next = match (picture, brief.ai) {
        (None, _) => "There is no picture yet.",
        (_, true) => "Ruru is checking the pictures.",
        (_, false) => "Open it to see the pictures.",
    };
    words(facts(incident), body(&lead, "", &[others, next]), picture)
}

/// The threat changed to what `new` says.
pub fn assessed(incident: &Incident, new: &Assessed) -> Words {
    let result = &new.result;
    let newest = |stills: &[Still]| stills.iter().max_by_key(|still| still.shows).cloned();
    let picture = newest(&new.stills).or_else(|| newest(&incident.stills));
    let time = picture.as_ref().map_or(result.at, |still| still.shows);
    let seen = format!("Seen on {} at {}.", on(&incident.cameras), at(time));
    let (prose, last) = match result.confidence {
        Some(confidence) => {
            let sure = match confidence {
                Confidence::Low => "The AI is not very confident.",
                Confidence::Medium => "The AI is fairly confident.",
                Confidence::High => "The AI is very confident.",
            };
            (&result.seen, sure)
        }
        None => (&result.why, "This does not mean it is safe."),
    };
    let name = if result.title.is_empty() {
        incident.subject()
    } else {
        result.title.clone()
    };
    words(
        format!("{}: {}", result.level(), inside(&name)),
        body("", prose, &[&seen, last]),
        picture.as_ref(),
    )
}

/// `new` cameras joined, the first of them at `since`.
pub fn joined(incident: &Incident, new: &[String], since: u64, brief: Brief) -> Words {
    let after = incident
        .cameras
        .first()
        .filter(|first| !new.contains(first))
        .map(|first| {
            format!(
                ", {} after {}",
                minutes(since.saturating_sub(incident.started)),
                on(std::slice::from_ref(first))
            )
        })
        .unwrap_or_default();
    let lead = format!("Now seen on {} at {}{after}.", on(new), at(since));
    let threat = match incident.assessments.last().map(|last| &last.result) {
        Some(last) if last.threat.is_some() => format!("Still {}.", inside(last.level())),
        Some(last) => format!("Still not assessed: {}", inside(&last.why)),
        None if brief.ai => "Not assessed yet.".into(),
        None => "Open it to see the pictures.".into(),
    };
    let picture = new
        .iter()
        .find_map(|camera| incident.stills.iter().find(|s| s.camera == *camera));
    words(
        format!("Also on {}: {}", on(new), inside(&incident.subject())),
        body(&lead, &threat, &[]),
        picture,
    )
}

fn period(level: &str, from: u64, to: u64, cameras: &[String]) -> String {
    let (from, to) = (at(from), at(to));
    let time = if from == to {
        format!("at {from}")
    } else {
        format!("{from} to {to}")
    };
    format!("{level}, {time}, on {}.", on(cameras))
}

/// The end without its report.
pub fn ended(incident: &Incident, now: u64) -> Words {
    let last = incident.assessments.last().map(|last| &last.result);
    let known = incident.known_threat();
    let prose = match last {
        Some(last) if last.threat.is_some() => last.seen.clone(),
        Some(last) if known.is_some() => {
            format!("The last assessment failed: {}", inside(&last.why))
        }
        Some(last) => last.why.clone(),
        None => String::new(),
    };
    let to = incident.ended.unwrap_or(now);
    let lead = period(level(known), incident.started, to, &incident.cameras);
    words(
        format!("Ended: {}", inside(&incident.subject())),
        body(&lead, &prose, &["The report will be in Ruru."]),
        incident.stills.iter().max_by_key(|still| still.shows),
    )
}

/// What `report` says, after `lead`.
fn findings(lead: &str, report: &Report, failed: &str) -> String {
    match (report.findings(), &report.written) {
        (Some(findings), _) => {
            let summary: Vec<&str> = findings
                .summary
                .iter()
                .map(|claim| claim.text.as_str())
                .collect();
            let doubts = report.uncertainties();
            let doubt = findings.uncertainties.first().or(doubts.first());
            let doubt = doubt.map_or_else(String::new, |doubt| fit(doubt, DOUBT, 1));
            body(lead, &summary.join(" "), &[&doubt])
        }
        (None, Some(written)) => body(
            lead,
            &format!("{failed}{}", written.why),
            &["This does not mean it is safe."],
        ),
        (None, None) => body(lead, "", &["The report will be in Ruru."]),
    }
}

/// The end and its report in one message.
pub fn ended_with(incident: &Incident, report: &Report) -> Words {
    let known = incident.known_threat();
    let threat = report.findings().map(|found| found.threat).or(known);
    let to = incident.ended.unwrap_or(report.to);
    let lead = period(level(threat), incident.started, to, &incident.cameras);
    // The threat is the live one then, which the report did not confirm.
    let failed = if known.is_some() {
        "The report was not assessed. "
    } else {
        ""
    };
    words(
        format!("Ended: {}", inside(&incident.subject())),
        findings(&lead, report, failed),
        report.key_still().or(incident.stills.last()),
    )
}

/// A report on its own, such as one on recent events.
pub fn reported(report: &Report) -> Words {
    let lead = period(report.level(), report.from, report.to, &report.cameras);
    words(
        format!("Report: {}", inside(&report.title)),
        findings(&lead, report, ""),
        report.key_still(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        Assessment, Threat,
        report::{Written, tests as reports},
    };

    /// Whether a message keeps to what was agreed.
    pub fn check(words: &Words) {
        let count = sentences(&words.body).len();
        assert!((2..=SENTENCES).contains(&count), "{count}: {}", words.body);
        assert!(words.body.chars().count() <= LIMIT, "{}", words.body);
        assert!(words.title.chars().count() <= TITLE, "{}", words.title);
    }

    const BRIEF: Brief = Brief {
        cameras: 5,
        ai: true,
        report: true,
    };

    /// A person at the front gate, whose pictures are in.
    fn incident() -> Incident {
        let mut incident = reports::incident();
        incident.reasons.clear();
        incident.objects = ["car".into(), "person".into()].into();
        incident.cameras = vec!["front_gate".into()];
        incident.started = 1000;
        incident.ended = None;
        incident.stills = vec![
            reports::still("front_gate", 1001),
            reports::still("front_gate", 1061),
        ];
        incident
    }

    fn answer(threat: Option<Threat>) -> Assessed {
        Assessed {
            result: Assessment {
                threat,
                confidence: threat.map(|_| Confidence::Medium),
                seen: "They tried the gate, then climbed over it.".into(),
                title: "Person climbed the front gate".into(),
                ..Assessment::failed(1062, "The AI did not answer.".into(), "AI".into())
            },
            evidence: String::new(),
            stills: vec![reports::still("front_gate", 1061)],
        }
    }

    #[test]
    fn a_start_says_who_where_and_when() {
        let start_with = |alone| start(&incident(), BRIEF, alone);
        let words = start_with(true);
        check(&words);
        assert_eq!(words.title, "Person and car at the front gate");
        assert_eq!(
            words.body,
            format!(
                "Seen at {} on Front gate. Nobody else is on the other cameras. Ruru is checking the pictures.",
                at(1000)
            )
        );
        assert_eq!(
            words.picture,
            Some(reports::still("front_gate", 1001).token)
        );
        assert!(!start_with(false).body.contains("other cameras"));
        let mut bare = incident();
        bare.stills.clear();
        bare.objects.clear();
        let words = start(&bare, BRIEF, false);
        check(&words);
        assert_eq!(words.title, "Activity at the front gate");
        assert!(words.body.ends_with("There is no picture yet.") && words.picture.is_none());
    }

    #[test]
    fn a_changed_threat_gives_the_cameras_time_and_confidence() {
        let words = assessed(&incident(), &answer(Some(Threat::High)));
        check(&words);
        assert_eq!(words.title, "High threat: person climbed the front gate");
        assert_eq!(
            words.body,
            format!(
                "They tried the gate, then climbed over it. Seen on Front gate at {}. The AI is fairly confident.",
                at(1061)
            )
        );
        let mut failed = answer(None);
        failed.result.title.clear();
        let words = assessed(&incident(), &failed);
        check(&words);
        assert_eq!(
            words.title,
            "Not assessed: person and car at the front gate"
        );
        assert!(words.body.starts_with("The AI did not answer. Seen on"));
        assert!(words.body.ends_with("does not mean it is safe."));
    }

    #[test]
    fn a_camera_that_joins_is_timed_from_the_first() {
        let mut incident = incident();
        incident.cameras.push("driveway".into());
        incident.stills.push(reports::still("driveway", 1125));
        let new = ["driveway".to_string()];
        incident.assessments.push(answer(Some(Threat::High)));
        let words = joined(&incident, &new, 1120, BRIEF);
        check(&words);
        assert_eq!(
            words.title,
            "Also on Driveway: person climbed the front gate"
        );
        assert_eq!(
            words.body,
            format!(
                "Now seen on Driveway at {}, two minutes after Front gate. Still high threat.",
                at(1120)
            )
        );
        assert_eq!(words.picture, Some(reports::still("driveway", 1125).token));
        incident.assessments.push(answer(None));
        let words = joined(&incident, &new, 1010, BRIEF);
        check(&words);
        assert!(words.body.contains("moments after Front gate"));
        assert!(
            words
                .body
                .ends_with("Still not assessed: the AI did not answer.")
        );
    }

    #[test]
    fn the_end_joins_the_report_with_its_main_doubt_last() {
        let report = reports::finished();
        let mut incident = incident();
        incident.ended = Some(1200);
        incident.assessments.push(answer(Some(Threat::Medium)));
        let words = ended_with(&incident, &report);
        check(&words);
        assert_eq!(words.title, "Ended: person climbed the front gate");
        assert_eq!(
            words.body,
            format!(
                "High threat, {} to {}, on Front gate. Someone forced <the> gate. It is dark.",
                at(1000),
                at(1200)
            )
        );
        assert_eq!(words.picture, report.key_still().map(|s| s.token.clone()));

        let failed = Report {
            written: Some(Written::failed("OpenAI refused the key.".into(), "".into())),
            ..report
        };
        let words = ended_with(&incident, &failed);
        check(&words);
        assert!(
            words.body.starts_with("Medium threat"),
            "the live one stays"
        );
        assert!(
            words
                .body
                .contains("The report was not assessed. OpenAI refused the key.")
        );
        incident.assessments.clear();
        let words = ended_with(&incident, &failed);
        check(&words);
        assert!(words.body.starts_with("Not assessed, "));
        check(&reported(&failed));
        check(&ended(&incident, 1200));
        incident.assessments.push(answer(Some(Threat::Medium)));
        incident.assessments.push(answer(None));
        let words = ended(&incident, 1200);
        check(&words);
        assert!(words.body.starts_with("Medium threat"));
        assert!(words.body.contains("The last assessment failed"));
    }

    #[test]
    fn long_words_and_many_cameras_stay_inside_the_limit() {
        let mut incident = incident();
        incident.cameras = (0..12).map(|n| format!("{}_{n}", "é".repeat(60))).collect();
        incident.reasons = vec!["Gate beam ".repeat(20)];
        incident.ended = Some(1200);
        let mut long = answer(Some(Threat::High));
        long.result.seen = "Someone walks. ".repeat(40);
        long.result.title.clear();
        let mut unbroken = answer(None);
        unbroken.result.why = "x".repeat(600);
        let mut report = reports::finished();
        let findings = report.written.as_mut().unwrap().findings.as_mut().unwrap();
        findings.summary[0].text = "word ".repeat(120);
        findings.uncertainties = vec!["doubt ".repeat(90)];
        for answer in [long, unbroken] {
            incident.assessments.push(answer.clone());
            check(&start(&incident, BRIEF, true));
            check(&assessed(&incident, &answer));
            check(&joined(&incident, &incident.cameras[1..], 1100, BRIEF));
            check(&ended(&incident, 1200));
            check(&ended_with(&incident, &report));
            check(&reported(&report));
        }
    }

    #[test]
    fn names_read_well_inside_a_sentence() {
        assert_eq!(inside("Front gate"), "front gate");
        assert_eq!(inside("CCTV pole"), "CCTV pole");
        assert_eq!(inside(""), "");
        let cameras: Vec<String> = ["a1", "b1", "c1", "d1", "e1"].map(String::from).into();
        assert_eq!(on(&cameras), "A1, B1, C1 and 2 more");
        assert_eq!(minutes(59), "moments");
        assert_eq!(minutes(60 * 10), "ten minutes");
        assert_eq!(minutes(60 * 11), "11 minutes");
    }
}
