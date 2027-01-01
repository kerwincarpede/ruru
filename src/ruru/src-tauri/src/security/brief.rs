use super::{
    Confidence, Threat,
    assess::{level, local},
    incident::{ALARM, Alarm, Asked, Assessed, Incident, Still, nearest_first},
    report::Report,
};
use crate::mqtt::discovery::camera_label;

pub const LIMIT: usize = 300;
const SENTENCES: usize = 4;
const DOUBT: usize = 110;
const TITLE: usize = 100;
const NAMED: usize = 3;
const ROOM: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Brief {
    pub cameras: usize,
    pub ai: bool,
    pub report: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Words {
    pub title: String,
    pub body: String,
    pub picture: Option<String>,
}

fn words(title: String, body: String, picture: Option<&Still>) -> Words {
    Words {
        title: clip(&title, TITLE),
        body,
        picture: picture.map(|still| still.token.clone()),
    }
}

pub fn clip(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.into();
    }
    let cut: String = text.chars().take(most.saturating_sub(1)).collect();
    let end = cut.rfind(' ').unwrap_or(cut.len());
    format!("{}…", cut[..end].trim_end_matches([' ', ',', ';', ':']))
}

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

pub fn fit(text: &str, room: usize, most: usize) -> String {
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

fn inside(text: &str) -> String {
    let mut chars = text.chars();
    match (chars.next(), chars.clone().next()) {
        (Some(first), second) if !second.is_some_and(char::is_uppercase) => {
            first.to_lowercase().chain(chars).collect()
        }
        _ => text.into(),
    }
}

pub fn outside(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

pub fn list(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}

pub fn on(cameras: &[String]) -> String {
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

pub fn at(time: u64) -> String {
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

pub fn facts(incident: &Incident) -> String {
    if let Some(reason) = incident.reasons.first() {
        return outside(reason);
    }
    let mut objects: Vec<String> = incident
        .objects
        .iter()
        .map(|object| inside(&camera_label(object)))
        .collect();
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
    let next = next(picture, brief.ai);
    words(facts(incident), body(&lead, "", &[others, next]), picture)
}

fn next(picture: Option<&Still>, ai: bool) -> &'static str {
    match (picture, ai) {
        (None, _) => "There is no picture yet.",
        (_, true) => "Ruru is checking the pictures.",
        (_, false) => "Open it to see the pictures.",
    }
}

pub fn requested(incident: &Incident, asked: &Asked, ai: bool) -> Words {
    let newest = |camera: &String| {
        let stills = incident.stills.iter().filter(|s| s.camera == *camera);
        stills.max_by_key(|still| still.shows)
    };
    let picture = nearest_first(&asked.cameras, &asked.near).find_map(newest);
    let lead = format!("Came in at {} for {}.", at(asked.at), on(&asked.cameras));
    let body = body(&lead, "", &[next(picture, ai)]);
    words(outside(&asked.reason), body, picture)
}

pub fn went_off(alarm: &Alarm) -> (String, String) {
    let at = at(alarm.at);
    let mut names: Vec<String> = alarm.sensors.iter().map(|s| s.name.clone()).collect();
    if names.is_empty() {
        let lead = format!("It went off at {at}. The sensor is not known.");
        return (ALARM.into(), lead);
    }
    if names.len() > NAMED {
        let more = names.split_off(NAMED).len();
        names.push(format!("{more} more"));
    }
    let title = clip(&format!("Alarm: {}", list(&names)), TITLE);
    (title, format!("It went off at {at}."))
}

pub fn alarm(alarm: &Alarm, ai: bool, picture: Option<&Still>) -> Words {
    let (title, lead) = went_off(alarm);
    let next = if ai {
        "Ruru is checking the cameras."
    } else {
        "Open it to see the pictures."
    };
    words(title, body(&lead, "", &[next]), picture)
}

pub fn assessed(incident: &Incident, new: &Assessed, answers: Option<&str>) -> Words {
    let result = &new.result;
    let newest = |stills: &[Still]| stills.iter().max_by_key(|still| still.shows).cloned();
    let picture = newest(&new.stills).or_else(|| newest(&incident.stills));
    let time = picture.as_ref().map_or(result.at, |still| still.shows);
    let seen = format!("Seen on {} at {}.", on(new.place(incident)), at(time));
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
    let name = match answers {
        _ if !result.title.is_empty() => result.title.clone(),
        Some(reason) => reason.into(),
        None => incident.subject(),
    };
    words(
        format!("{}: {}", result.level(), inside(&name)),
        body("", prose, &[&seen, last]),
        picture.as_ref(),
    )
}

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
    let threat = match incident.standing_answer().map(|answer| &answer.result) {
        Some(last) if last.threat.is_some() => format!("Still {}.", inside(last.level())),
        Some(_) => "The AI has not answered yet.".into(),
        None if brief.ai => "The AI has not answered yet.".into(),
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

fn known_level(threat: Option<Threat>) -> &'static str {
    threat.map_or("", |threat| level(Some(threat)))
}

fn period(level: &str, from: u64, to: u64, cameras: &[String]) -> String {
    let (from, to) = (at(from), at(to));
    let time = if from == to {
        format!("at {from}")
    } else {
        format!("{from} to {to}")
    };
    if level.is_empty() {
        return outside(&format!("{time}, on {}.", on(cameras)));
    }
    format!("{level}, {time}, on {}.", on(cameras))
}

pub fn ended(incident: &Incident, now: u64) -> Words {
    let last = incident.assessments.last().map(|last| &last.result);
    let main = incident.main_answer().map(|main| &main.result);
    let known = incident.known_threat();
    let prose = match (last, main) {
        (Some(last), Some(_)) if last.threat.is_none() => {
            format!("The last assessment failed: {}", inside(&last.why))
        }
        (_, Some(main)) => main.seen.clone(),
        (Some(last), None) => last.why.clone(),
        (None, None) => String::new(),
    };
    let to = incident.ended.unwrap_or(now);
    let lead = period(known_level(known), incident.started, to, &incident.cameras);
    words(
        format!("Ended: {}", inside(&incident.subject())),
        body(&lead, &prose, &["The report will be in Ruru."]),
        incident.stills.iter().max_by_key(|still| still.shows),
    )
}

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

pub fn ended_with(incident: &Incident, report: &Report) -> Words {
    let known = incident.known_threat();
    let threat = report.findings().map(|found| found.threat).or(known);
    let to = incident.ended.unwrap_or(report.to);
    let lead = period(known_level(threat), incident.started, to, &incident.cameras);
    let heading = match report.findings() {
        Some(_) => report.heading(),
        None => incident.subject(),
    };
    let failed = if known.is_some() {
        "The AI could not write the report. "
    } else {
        ""
    };
    words(
        format!("Ended: {}", inside(&heading)),
        findings(&lead, report, failed),
        report.key_still().or(incident.stills.last()),
    )
}

pub fn reported(report: &Report) -> Words {
    let threat = report.findings().map(|found| found.threat);
    let lead = period(known_level(threat), report.from, report.to, &report.cameras);
    words(
        format!("Report: {}", inside(&report.heading())),
        findings(&lead, report, ""),
        report.key_still(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        Assessment,
        incident::About,
        report::{Written, tests as reports},
    };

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
            about: None,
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
        let words = assessed(&incident(), &answer(Some(Threat::High)), None);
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
        let words = assessed(&incident(), &failed, None);
        check(&words);
        assert_eq!(
            words.title,
            "Not assessed: person and car at the front gate"
        );
        assert!(words.body.starts_with("The AI did not answer. Seen on"));
        assert!(words.body.ends_with("does not mean it is safe."));
    }

    #[test]
    fn a_changed_threat_names_only_the_camera_it_is_about() {
        let mut incident = incident();
        incident.cameras.push("yard".into());
        let mut new = answer(Some(Threat::High));
        new.about = Some(About {
            cameras: vec!["yard".into()],
            requests: 0,
        });
        let words = assessed(&incident, &new, None);
        assert!(words.body.contains("Seen on Yard at"), "{}", words.body);
        new.about.as_mut().unwrap().cameras = incident.cameras.clone();
        new.result.camera = Some("front_gate".into());
        let words = assessed(&incident, &new, None);
        assert!(words.body.contains("Seen on Front gate at"));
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
        assert!(words.body.ends_with("The AI has not answered yet."));
    }

    #[test]
    fn the_end_joins_the_report_with_its_main_doubt_last() {
        let report = reports::finished();
        let mut incident = incident();
        incident.ended = Some(1200);
        incident.assessments.push(answer(Some(Threat::Medium)));
        let words = ended_with(&incident, &report);
        check(&words);
        assert_eq!(words.title, "Ended: someone forced the *gate*");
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
                .contains("The AI could not write the report. OpenAI refused the key.")
        );
        incident.assessments.clear();
        let words = ended_with(&incident, &failed);
        check(&words);
        assert!(!words.body.contains("ot assessed"));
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
            check(&assessed(&incident, &answer, Some(&incident.reasons[0])));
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
