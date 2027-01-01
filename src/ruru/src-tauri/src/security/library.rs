use std::{
    fs,
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

use super::{
    ReportItem,
    assess::{self, Texts},
    config::Files,
    mail::Letter,
    now, render,
    report::{self, Report, Writers, Written},
    store::Store,
};

fn store(files: &Files) -> Result<Store, String> {
    Store::open(files.incidents()).map_err(|err| format!("Could not open the saved reports: {err}"))
}

fn load(store: &Store, id: &str) -> Result<Report, String> {
    store
        .load_report(id)
        .map_err(|err| format!("Could not read that report: {err}"))
}

pub fn list(files: &Files) -> Result<Vec<ReportItem>, String> {
    if !files.incidents().exists() {
        return Ok(Vec::new());
    }
    let reports = store(files)?
        .reports()
        .map_err(|err| format!("Could not read the saved reports: {err}"))?;
    Ok(reports
        .into_iter()
        .map(|report| ReportItem {
            threat: report.findings().map(|findings| findings.threat),
            finished: report.written.is_some(),
            created: report.created,
            title: report.heading(),
            id: report.id,
        })
        .collect())
}

fn html(store: &Store, report: &Report) -> String {
    render::html(report, |token| {
        fs::read(store.still_path(&report.id, token)).ok()
    })
}

pub fn open(files: &Files, id: &str, other: Option<Written>) -> Result<String, String> {
    let store = store(files)?;
    let mut report = load(&store, id)?;
    if other.is_some() {
        report.written = other;
    }
    Ok(html(&store, &report))
}

pub fn export(files: &Files, id: &str, folder: &Path) -> Result<String, String> {
    let store = store(files)?;
    let report = load(&store, id)?;
    let html = html(&store, &report);
    let failed = |err: io::Error| format!("The report could not be exported: {err}");
    fs::create_dir_all(folder).map_err(failed)?;
    let name = render::file_name(&report);
    let stem = name.trim_end_matches(".html");
    for copy in 1..100 {
        let path = folder.join(if copy == 1 {
            name.clone()
        } else {
            format!("{stem}-{copy}.html")
        });
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path);
        match file {
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(failed(err)),
            Ok(mut file) => {
                file.write_all(html.as_bytes()).map_err(failed)?;
                return Ok(path.display().to_string());
            }
        }
    }
    Err("That report was already exported many times.".into())
}

pub fn delete(files: &Files, id: &str) -> Result<(), String> {
    let store = store(files)?;
    if store.load(id).is_ok_and(|incident| incident.is_open()) {
        return Err("That incident is still going on.".into());
    }
    store
        .delete(id)
        .map_err(|err| format!("The report could not be deleted: {err}"))
}

pub fn letter(files: &Files, report: &Report, ai: bool) -> Result<Letter, String> {
    let store = store(files)?;
    let name = render::file_name(report);
    let short = name.trim_start_matches("ruru-").to_string();
    Ok(Letter {
        id: report.id.clone(),
        subject: format!("Report: {}", render::title(report, ai)),
        text: render::text(report, ai),
        html: Some((short, render::worded(report, ai, html(&store, report)))),
    })
}

pub async fn again(
    files: Files,
    id: &str,
    writers: Writers,
    texts: Texts,
) -> Result<Written, String> {
    let mut report = load(&store(&files)?, id)?;
    if report.written.is_none() {
        return Err("That report is still being written.".into());
    }
    files.config()?.home.keep(&mut report.activity);
    let turn = assess::take_turn(&files, now()).map_err(assess::Refused::explain)?;
    let written = report::try_again(turn, writers, files, texts, report).await;
    if written.findings.is_some() {
        Ok(written)
    } else {
        Err(written.why)
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use serde_json::json;

    use super::*;
    use crate::security::{
        Assessment, Provider, Threat,
        ai::Ai,
        brief, incidents,
        report::tests::{ANSWER, finished, incident},
        store::TestDir,
        testing::server,
    };

    fn saved(dir: &TestDir) -> (Files, Store, Report) {
        let files = Files::at(&dir.0);
        assert!(list(&files).unwrap().is_empty());
        let store = Store::open(files.incidents()).unwrap();
        let mut report = finished();
        store.begin_report(&report).unwrap();
        for still in &mut report.stills {
            still.token = store.save_still(&report.id, b"picture").unwrap();
        }
        store.save_report(&report).unwrap();
        store.save(&incident()).unwrap();
        (files, store, report)
    }

    #[test]
    fn reports_are_listed_opened_exported_and_deleted() {
        let dir = TestDir::new();
        let (files, store, report) = saved(&dir);
        let listed = list(&files).unwrap();
        assert_eq!(listed[0].title, "Someone forced the *gate*");
        assert_eq!(listed[0].threat, Some(Threat::High));
        assert!(
            open(&files, &report.id, None)
                .unwrap()
                .contains("base64,cGljdHVyZQ==")
        );

        let folder = dir.0.join("Downloads");
        let first = export(&files, &report.id, &folder).unwrap();
        let second = export(&files, &report.id, &folder).unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(&first).unwrap(), fs::read(&second).unwrap());
        let mode = fs::metadata(&first).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        let mut going_on = incident();
        going_on.ended = None;
        store.save(&going_on).unwrap();
        assert!(delete(&files, &report.id).unwrap_err().contains("going on"));
        store.save(&incident()).unwrap();
        delete(&files, &report.id).unwrap();
        assert!(list(&files).unwrap().is_empty() && !store.has(&report.id));
        assert!(delete(&files, "../x").is_err());
        assert!(open(&files, "../x", None).is_err());
    }

    #[test]
    fn a_report_is_written_again_and_left_as_it_was() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let (files, store, report) = saved(&dir);
            let answer = ANSWER.replace("break-in", "delivery");
            let reply = json!({ "choices": [{ "message": { "content": answer } }] });
            let (url, mut asked) = server(move |_| reply.to_string().into_bytes()).await;
            let writers = Writers {
                ai: Ai {
                    provider: Provider::Ollama,
                    model: "eyes-1".into(),
                    url,
                    key: String::new(),
                },
                reviewer: None,
            };
            let texts = Texts {
                instructions: "Be brief.".into(),
                normal: "A cat".into(),
            };
            let written = again(files.clone(), &report.id, writers, texts)
                .await
                .unwrap();
            let asked = asked.recv().await.unwrap();
            assert!(asked.contains("Be brief.") && asked.contains("P2: Yard at"));
            assert!(
                open(&files, &report.id, Some(written))
                    .unwrap()
                    .contains("delivery")
            );
            assert!(!open(&files, &report.id, None).unwrap().contains("delivery"));
            assert_eq!(store.load_report(&report.id).unwrap(), report);
            assert_eq!(assess::count(&files, now()), 1);
            let cost = crate::security::spent::cost(&files, &report.id).unwrap();
            assert_eq!(cost.questions, 0, "a try is not the incident's");
        });
    }

    #[test]
    fn who_answered_stays_out_of_the_ai_s_questions_reports_and_email() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let report = finished();
        assert_eq!(report.responses[0].by.as_deref(), Some("Sam"));
        let letter = letter(&files, &report, true).unwrap();
        let (_, attached) = letter.html.unwrap();
        for (what, text) in [
            ("a live question", assess::evidence(&incident(), 1300)),
            ("a report's question", report.evidence()),
            ("the subject", letter.subject),
            ("the email", letter.text),
            ("the attached report", attached),
            ("Gotify", render::gotify(&report, None, false).to_string()),
            ("Home Assistant", render::attributes(&report).to_string()),
        ] {
            assert!(!text.contains("Sam"), "{what}: {text}");
        }
    }

    #[test]
    fn the_email_carries_the_whole_report() {
        let dir = TestDir::new();
        let (files, _, report) = saved(&dir);
        let letter = letter(&files, &report, true).unwrap();
        assert_eq!(
            letter.subject,
            "Report: High threat: Someone forced the *gate*"
        );
        let (name, html) = letter.html.unwrap();
        assert!(name.starts_with("report-") && html.contains("data:image/jpeg"));
        assert!(letter.text.contains("It looks like a break-in."));
    }

    #[test]
    fn every_place_names_an_incident_the_same_way() {
        let dir = TestDir::new();
        let (files, store, mut report) = saved(&dir);
        let mut incident = incident();
        incident
            .assessments
            .push(crate::security::incident::Assessed {
                about: None,
                result: Assessment {
                    threat: Some(Threat::Low),
                    title: "Cat on the wall".into(),
                    ..Assessment::failed(1010, "A cat.".into(), "AI".into())
                },
                evidence: String::new(),
                stills: Vec::new(),
            });
        store.save(&incident).unwrap();
        report.title = Report::of_incident(&incident, 1200).title;
        let written = report.written.clone().unwrap();
        for (title, written) in [
            ("Someone forced the *gate*", written.clone()),
            (
                "Someone forced <the> gate",
                Written {
                    title: String::new(),
                    unchecked: "It timed out.".into(),
                    ..written
                },
            ),
            (
                "Cat on the wall",
                Written::failed("It timed out.".into(), "AI".into()),
            ),
        ] {
            report.written = Some(written);
            store.save_report(&report).unwrap();
            assert_eq!(incidents::list(&files).unwrap()[0].title, title);
            let page = incidents::open(&files, &report.id).unwrap();
            assert_eq!(page.item.title, title);
            assert_eq!(list(&files).unwrap()[0].title, title);
            assert_eq!(render::attributes(&report)["title"], title);
            assert!(render::headline(&report).ends_with(title));
            let gotify = render::gotify(&report, None, true);
            assert!(gotify["title"].as_str().unwrap().ends_with(title));
            assert!(
                letter(&files, &report, true)
                    .unwrap()
                    .subject
                    .ends_with(title)
            );
            let end = brief::ended_with(&incident, &report).title;
            assert_eq!(
                end.to_lowercase(),
                format!("ended: {}", title.to_lowercase())
            );
        }
    }

    #[test]
    fn a_failed_report_from_before_has_the_incident_s_title_everywhere() {
        let dir = TestDir::new();
        let (files, store, mut report) = saved(&dir);
        let mut incident = incident();
        incident
            .assessments
            .push(crate::security::incident::Assessed {
                about: None,
                result: Assessment {
                    threat: Some(Threat::Low),
                    title: "cat on the wall".into(),
                    ..Assessment::failed(1010, "A cat.".into(), "AI".into())
                },
                evidence: String::new(),
                stills: Vec::new(),
            });
        store.save(&incident).unwrap();
        report.title = "Alert at Yard".into();
        report.written = Some(Written::failed("It timed out.".into(), "AI".into()));
        store.save_report(&report).unwrap();
        let title = "Cat on the wall";
        assert_eq!(incidents::list(&files).unwrap()[0].title, title);
        let page = incidents::open(&files, &report.id).unwrap();
        assert_eq!(page.item.title, title);
        assert_eq!(list(&files).unwrap()[0].title, title);
        let heading = format!("<h1>{title}</h1>");
        assert!(open(&files, &report.id, None).unwrap().contains(&heading));
        let (_, page) = incidents::export(&files, &report.id).unwrap();
        assert!(page.contains(&heading));
        let path = export(&files, &report.id, &dir.0.join("Downloads")).unwrap();
        assert!(fs::read_to_string(path).unwrap().contains(&heading));
    }

    #[test]
    fn an_email_with_an_ai_never_says_not_assessed() {
        let dir = TestDir::new();
        let (files, _, mut report) = saved(&dir);
        report.written = Some(Written::failed("It timed out.".into(), "AI".into()));
        let failed = Assessment::failed(1100, "No answer.".into(), "AI".into());
        report.assessments.push(failed);
        for (ai, subject) in [
            (true, "Report: Gate *beam*"),
            (false, "Report: Not assessed: Gate *beam*"),
        ] {
            let letter = letter(&files, &report, ai).unwrap();
            let (_, attached) = letter.html.unwrap();
            assert_eq!(letter.subject, subject);
            for text in [letter.text, attached] {
                assert_eq!(text.contains("Not assessed"), !ai, "{text}");
                assert_eq!(text.contains("No answer from the AI"), ai);
                assert!(text.contains("It timed out."));
            }
        }
    }
}
