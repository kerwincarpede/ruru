use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

use super::{
    assess::{level, local},
    incident::{Response, Still, Verdict, plain},
    links, map,
    report::{Claim, Report, number},
};
use crate::mqtt::discovery::camera_label;

const MAX_STATE: usize = 255;
const MAX_ATTRIBUTE: usize = 6 * 1024;

pub fn headline(report: &Report) -> String {
    let text = format!("{}: {}", report.level(), report.heading());
    if text.chars().count() > MAX_STATE {
        let cut: String = text.chars().take(MAX_STATE - 1).collect();
        format!("{cut}…")
    } else {
        text
    }
}

fn day(at: u64) -> String {
    local(at, "%-d %B %Y")
}

fn period(report: &Report) -> String {
    let (from, to) = (day(report.from), day(report.to));
    let end = local(report.to, "%H:%M");
    let start = local(report.from, "%H:%M");
    if from == to {
        format!("{from}, {start} to {end}")
    } else {
        format!("{from}, {start} to {to}, {end}")
    }
}

fn cited(claim: &Claim) -> String {
    claim
        .cites
        .iter()
        .filter_map(|id| match number(id, 'P') {
            Some(at) => Some(format!("Picture {}", at + 1)),
            None => Some(format!("Event {}", number(id, 'E')? + 1)),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn answered(response: &Response) -> &'static str {
    match response.response {
        Verdict::Confirmed => "Real concern",
        Verdict::Dismissed => "All fine",
    }
}

fn timeline(report: &Report) -> Vec<(String, String, String)> {
    let at_camera = |camera: &str| camera_label(camera);
    let mut entries: Vec<(u64, String, String)> = Vec::new();
    for (index, event) in report.events.iter().enumerate() {
        let mut what = event.what.clone();
        if !event.camera.is_empty() {
            what = format!("{}: {what}", at_camera(&event.camera));
        }
        if let Some(until) = event.until {
            what.push_str(&format!(", until {}", local(until, "%H:%M:%S")));
        }
        entries.push((event.at, format!("Event {}", index + 1), what));
    }
    for (index, still) in report.stills.iter().enumerate() {
        entries.push((
            still.shows,
            format!("Picture {}", index + 1),
            at_camera(&still.camera),
        ));
    }
    for earlier in &report.assessments {
        entries.push((
            earlier.at,
            "Live assessment".into(),
            format!("{}. {}", level(earlier.threat), earlier.why),
        ));
    }
    for response in &report.responses {
        entries.push((
            response.at,
            "Your response".into(),
            answered(response).into(),
        ));
    }
    entries.sort_by_key(|(at, ..)| *at);
    let one_day = day(report.from) == day(report.to);
    entries
        .into_iter()
        .map(|(at, name, what)| {
            let format = if one_day {
                "%H:%M:%S"
            } else {
                "%-d %b %H:%M:%S"
            };
            (local(at, format), name, what)
        })
        .collect()
}

struct Part {
    heading: &'static str,
    lines: Vec<String>,
    prose: bool,
}

fn parts(report: &Report) -> Vec<Part> {
    let list = |heading, lines| Part {
        heading,
        lines,
        prose: false,
    };
    let claims = |claims: &[Claim]| {
        claims
            .iter()
            .map(|claim| format!("{} ({})", claim.text, cited(claim)))
            .collect::<Vec<_>>()
    };
    let mut parts = Vec::new();
    match (report.findings(), &report.written) {
        (Some(findings), _) => {
            parts.push(Part {
                heading: "Summary",
                lines: claims(&findings.summary),
                prose: true,
            });
            let steps = steps(report);
            if !steps.is_empty() {
                parts.push(list("Step by step", steps));
            }
            let observed = claims(&findings.observations);
            parts.push(list(
                "What the cameras recorded",
                if observed.is_empty() {
                    vec!["The AI gave no observations it could support.".into()]
                } else {
                    observed
                },
            ));
            let mut concluded = claims(&findings.conclusions);
            concluded.push(format!("Confidence: {}.", findings.confidence.name()));
            parts.push(list("What it probably means", concluded));
        }
        (None, Some(written)) => parts.push(Part {
            heading: "Not assessed",
            lines: vec![
                format!("{} These are the facts Ruru collected.", written.why),
                "Not assessed does not mean safe. Look at the pictures yourself.".into(),
            ],
            prose: true,
        }),
        (None, None) => parts.push(Part {
            heading: "Not finished",
            lines: vec!["This report is still being written.".into()],
            prose: true,
        }),
    }
    let timeline = timeline(report);
    if !timeline.is_empty() {
        parts.push(list(
            "Timeline",
            timeline
                .into_iter()
                .map(|(at, name, what)| format!("{at} – {name} – {what}"))
                .collect(),
        ));
    }
    parts.push(Part {
        heading: "Your response",
        lines: vec![match report.responses.last() {
            Some(response) => format!("{}.", answered(response)),
            None => "None yet.".into(),
        }],
        prose: true,
    });
    let open = report.uncertainties();
    if !open.is_empty() {
        parts.push(list("What is uncertain", open));
    }
    parts
}

fn steps(report: &Report) -> Vec<String> {
    let Some(diagram) = report.diagram() else {
        return Vec::new();
    };
    diagram
        .steps
        .iter()
        .enumerate()
        .map(|(index, step)| {
            let actor = step.actor.and_then(|actor| diagram.actors.get(actor));
            let who = actor.map(|actor| format!("{}: ", actor.name));
            let place = diagram.places.get(step.place);
            format!(
                "{}. {} – {} – {}{}{}",
                index + 1,
                local(step.at, "%H:%M:%S"),
                place.map_or("", |place| place.name.as_str()),
                who.unwrap_or_default(),
                step.text,
                if step.seen {
                    ""
                } else {
                    " (worked out, not seen)"
                },
            )
        })
        .collect()
}

fn facts(report: &Report) -> Vec<String> {
    let labels = |names: &[String]| {
        names
            .iter()
            .map(|name| camera_label(name))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut facts = vec![
        format!("Time: {}", period(report)),
        format!("Cameras: {}", labels(&report.cameras)),
    ];
    if !report.objects.is_empty() {
        facts.push(format!("Frigate saw: {}", labels(&report.objects)));
    }
    facts
}

fn footer(report: &Report) -> String {
    match &report.written {
        Some(written) if written.findings.is_some() => {
            let checked = if written.reviewer.is_empty() {
                String::new()
            } else {
                format!(" and checked by {}", written.reviewer)
            };
            format!(
                "Written by {}{checked} from the pictures and events above. It can be wrong.",
                written.model
            )
        }
        _ => "Collected by Ruru.".into(),
    }
}

fn markdown(report: &Report) -> String {
    let mut out = format!("**{}**\n\n", report.level());
    for fact in facts(report) {
        out.push_str(&format!("{}  \n", plain(&fact)));
    }
    for part in parts(report) {
        out.push_str(&format!("\n### {}\n\n", part.heading));
        for line in part.lines {
            let line = plain(&line);
            out.push_str(&if part.prose {
                format!("{line}\n\n")
            } else {
                format!("- {line}\n")
            });
        }
    }
    out.push_str(&format!("\n{}", plain(&footer(report))));
    out
}

fn unanswered(report: &Report, ai: bool) -> bool {
    ai && report.findings().is_none()
}

pub fn title(report: &Report, ai: bool) -> String {
    if unanswered(report, ai) {
        report.heading()
    } else {
        headline(report)
    }
}

pub fn worded(report: &Report, ai: bool, text: String) -> String {
    if !unanswered(report, ai) {
        return text;
    }
    text.replace(
        "Not assessed does not mean safe",
        "That does not mean it is safe",
    )
    .replace("Not assessed", "No answer from the AI")
}

pub fn gotify(report: &Report, links: Option<&str>, ai: bool) -> Value {
    let title = title(report, ai);
    let mut text = worded(report, ai, markdown(report));
    let mut extras = json!({ "client::display": { "contentType": "text/markdown" } });
    if let Some(base) = links {
        for (index, still) in report.stills.iter().enumerate() {
            text.push_str(&format!(
                "\n\n{}\n\n![Picture {}]({})",
                plain(&caption(index, still)),
                index + 1,
                links::address(base, &still.token)
            ));
        }
        if let Some(still) = report.key_still() {
            let picture = links::address(base, &still.token);
            extras["client::notification"] = json!({
                "bigImageUrl": picture,
                "click": { "url": picture },
            });
        }
    }
    json!({
        "title": format!("Report: {title}"),
        "message": text,
        "priority": 2,
        "extras": extras,
    })
}

pub fn attributes(report: &Report) -> Value {
    let mut text = markdown(report);
    if text.len() > MAX_ATTRIBUTE {
        let mut end = MAX_ATTRIBUTE;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(text[..end].rfind('\n').unwrap_or(end));
        text.push_str("\n\n…");
    }
    let findings = report.findings();
    json!({
        "id": report.id,
        "title": report.heading(),
        "from": report.from,
        "to": report.to,
        "threat": findings.map_or("not assessed", |findings| findings.threat.name()),
        "confidence": findings.map(|findings| findings.confidence),
        "summary": summary(report),
        "cameras": report.cameras,
        "response": report.responses.last().map(|last| last.response),
        "report": text,
    })
}

fn summary(report: &Report) -> String {
    match (report.findings(), &report.written) {
        (Some(findings), _) => findings
            .summary
            .iter()
            .map(|claim| claim.text.as_str())
            .collect::<Vec<_>>()
            .join(" "),
        (None, Some(written)) => written.why.clone(),
        (None, None) => String::new(),
    }
}

pub fn text(report: &Report, ai: bool) -> String {
    let mut out = format!("{}\n\n{}\n", title(report, ai), facts(report).join("\n"));
    for part in parts(report) {
        out.push_str(&format!("\n{}\n", part.heading));
        for line in part.lines {
            out.push_str(&if part.prose {
                format!("{line}\n")
            } else {
                format!("- {line}\n")
            });
        }
    }
    out.push_str(&format!(
        "\n{}\nThe attached file has the pictures.\n",
        footer(report)
    ));
    worded(report, ai, out)
}

fn caption(index: usize, still: &Still) -> String {
    format!(
        "Picture {}: {}, {}",
        index + 1,
        camera_label(&still.camera),
        local(still.shows, "%H:%M:%S")
    )
}

pub fn file_name(report: &Report) -> String {
    format!(
        "ruru-report-{}.html",
        local(report.created, "%Y-%m-%d-%H%M")
    )
}

pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

const STYLE: &str = ":root{color-scheme:light dark;--text:#1d2330;--muted:#5b6475;--line:#d9dee7;--card:#f5f7fa;--page:#fff}\
@media(prefers-color-scheme:dark){:root{--text:#e8ebf1;--muted:#a3adbd;--line:#363e4c;--card:#1f2530;--page:#161b24}body{background:#161b24}}\
body{margin:0 auto;max-width:46rem;padding:1.25rem;font:16px/1.5 system-ui,sans-serif;color:var(--text);overflow-wrap:anywhere}\
h1{font-size:1.4rem;line-height:1.25;margin:.25rem 0 .75rem}h2{font-size:1.05rem;margin:1.5rem 0 .5rem}\
p{margin:.4rem 0}ul{margin:0;padding-left:1.2rem}li{margin:.3rem 0}\
.level{display:inline-block;padding:.15rem .6rem;border:1px solid var(--line);border-radius:6px;background:var(--card);font-weight:600}\
.high{border-color:#c62828;background:#c62828;color:#fff}.medium{border-color:#b26a00;background:#b26a00;color:#fff}\
.facts,footer{color:var(--muted);font-size:.92rem}figure{margin:1rem 0}img{display:block;max-width:100%;border-radius:8px}\
.map{display:block;max-width:100%;height:auto;margin:1rem 0;font:600 13px system-ui,sans-serif}.map rect{fill:var(--card);stroke:var(--line)}.map text{fill:var(--text);text-anchor:middle}.map .way{fill:none;stroke:var(--muted);stroke-width:2}.map .guess{stroke-dasharray:4 5}.map circle{fill:var(--text)}.map .step{fill:var(--page)}\
figcaption{margin-top:.35rem;color:var(--muted);font-size:.92rem}footer{margin-top:1.5rem;padding-top:.75rem;border-top:1px solid var(--line)}";

pub fn html(report: &Report, picture: impl Fn(&str) -> Option<Vec<u8>>) -> String {
    let class = report
        .findings()
        .map_or("", |findings| findings.threat.name());
    let mut out = format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\">\
<title>{title}</title><style>{STYLE}</style></head><body>\
<header><p class=\"level {class}\">{level}</p><h1>{title}</h1>",
        title = escape(&report.heading()),
        level = report.level(),
    );
    for fact in facts(report) {
        out.push_str(&format!("<p class=\"facts\">{}</p>", escape(&fact)));
    }
    out.push_str("</header>");
    for part in parts(report) {
        out.push_str(&format!("<section><h2>{}</h2>", part.heading));
        let tag = if part.prose { "p" } else { "li" };
        let lines: String = part
            .lines
            .iter()
            .map(|line| format!("<{tag}>{}</{tag}>", escape(line)))
            .collect();
        out.push_str(&if part.prose {
            lines
        } else {
            format!("<ul>{lines}</ul>")
        });
        out.push_str("</section>");
        if part.heading == "Summary"
            && let Some(diagram) = report.diagram()
        {
            out.push_str(&map::svg(diagram));
        }
    }
    if !report.stills.is_empty() {
        out.push_str("<section><h2>Pictures</h2>");
        for (index, still) in report.stills.iter().enumerate() {
            let caption = escape(&caption(index, still));
            out.push_str(&match picture(&still.token) {
                Some(jpeg) => format!(
                    "<figure><img alt=\"{caption}\" src=\"data:image/jpeg;base64,{}\"><figcaption>{caption}</figcaption></figure>",
                    STANDARD.encode(jpeg)
                ),
                None => format!("<p>{caption}: the picture is missing.</p>"),
            });
        }
        out.push_str("</section>");
    }
    out.push_str(&format!(
        "<footer>{}</footer></body></html>\n",
        escape(&footer(report))
    ));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::report::{Written, tests::finished};

    #[test]
    fn a_browser_may_show_the_styles_in_ruru_s_page() {
        let hash = ring::digest::digest(&ring::digest::SHA256, STYLE.as_bytes());
        let allowed = format!("'sha256-{}'", STANDARD.encode(hash));
        assert!(
            crate::remote::server::CONTENT_POLICY.contains(&allowed),
            "{allowed}"
        );
    }

    fn failed() -> Report {
        Report {
            written: Some(Written::failed(
                "OpenAI refused the key.".into(),
                "OpenAI".into(),
            )),
            ..finished()
        }
    }

    #[test]
    fn the_html_file_holds_everything_and_cannot_be_written_into() {
        let html = html(&finished(), |_| Some(vec![0xff, 0xd8, 0xff]));
        for part in [
            "High threat",
            "Someone forced &lt;the&gt; gate. (Picture 1, Event 1)",
            "What the cameras recorded",
            "What it probably means",
            "Timeline",
            "Yard: Alert: Person",
            "Real concern.",
            "It is dark.",
            "data:image/jpeg;base64,/9j/",
        ] {
            assert!(html.contains(part), "{part}");
        }
        assert!(!html.contains("<the>") && !html.contains("http://") && !html.contains("<script"));
        assert!(html.find("What the cameras recorded") < html.find("What it probably means"));
    }

    #[test]
    fn a_failed_report_gives_the_facts_and_never_reads_as_safe() {
        let report = failed();
        for text in [text(&report, false), html(&report, |_| None)] {
            assert!(text.contains("Not assessed"));
            assert!(text.contains("OpenAI refused the key."));
            assert!(text.contains("does not mean safe"));
            assert!(text.contains("Yard: Alert: Person"));
            assert!(!text.contains("No threat") && !text.contains("break-in"));
        }
        assert_eq!(attributes(&report)["threat"], "not assessed");
    }

    #[test]
    fn gotify_gets_markdown_that_names_from_outside_cannot_write() {
        let body = gotify(&finished(), Some("http://wall:8790"), true);
        assert_eq!(
            body["title"],
            "Report: High threat: Someone forced the *gate*"
        );
        assert_eq!(body["priority"], 2);
        let text = body["message"].as_str().unwrap();
        assert!(text.contains("### Summary") && text.contains("Request: Gate \\*beam\\*"));
        assert!(text.contains("![Picture 2](http://wall:8790/s/"));
        let picture = body["extras"]["client::notification"]["bigImageUrl"].as_str();
        assert!(picture.unwrap().ends_with("424.jpg"), "the key picture");
        let plain = gotify(&finished(), None, false);
        assert!(!plain["message"].as_str().unwrap().contains("!["));
    }

    #[test]
    fn home_assistant_gets_a_state_and_attributes_it_can_keep() {
        let mut report = finished();
        report.written.as_mut().unwrap().title = "é".repeat(400);
        report.events = vec![report.events[0].clone(); 40];
        for event in &mut report.events {
            event.what = "é".repeat(200);
        }
        assert_eq!(headline(&report).chars().count(), 255);
        let attributes = attributes(&report);
        assert_eq!(attributes["summary"], "Someone forced <the> gate.");
        assert!(attributes.to_string().len() < 16 * 1024);
        assert!(attributes["report"].as_str().unwrap().ends_with('…'));
    }

    #[test]
    fn a_reviewed_report_has_its_map_steps_and_who_checked_it() {
        let mut report = finished();
        let written = report.written.as_mut().unwrap();
        written.title = "Person forced the gate".into();
        written.reviewer = "Claude Code (claude-opus-5-6)".into();
        written.diagram = Some(crate::security::diagram::tests::diagram());
        let page = html(&report, |_| None);
        assert!(page.contains("<h1>Person forced the gate</h1>") && page.contains("<svg"));
        let text = text(&report, true);
        assert!(text.starts_with("High threat: Person forced the gate"));
        assert!(text.contains("Front gate – Person in a coat: Walks in"));
        assert!(text.contains("Opens (worked out, not seen)"));
        assert!(text.contains("and checked by Claude Code (claude-opus-5-6)"));
        assert_eq!(attributes(&report)["title"], "Person forced the gate");
    }
}
