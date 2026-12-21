//! **Try on a past incident**: the same pictures and details again, with the
//! instructions on the page. It sends no messages and saves nothing but its
//! place in the hourly count.

use super::{
    Assessment, PastIncident,
    ai::Ai,
    assess::{self, Texts},
    config::Files,
    incident::{Assessed, Incident},
    now,
    store::Store,
};

/// The most incidents offered.
const OFFERED: usize = 50;

/// The assessment to compare with: the last real answer, or else the last
/// failure that was asked about pictures.
fn saved(incident: &Incident) -> Option<&Assessed> {
    let newest = || incident.assessments.iter().rev();
    newest()
        .find(|assessed| assessed.result.threat.is_some())
        .or_else(|| newest().find(|assessed| !assessed.stills.is_empty()))
}

fn usable(incident: &Incident) -> bool {
    !incident.is_open() && !incident.stills.is_empty()
}

/// The newest ended incidents with pictures. Blocks.
pub fn list(files: &Files) -> Result<Vec<PastIncident>, String> {
    if !files.incidents().exists() {
        return Ok(Vec::new());
    }
    let found = Store::open(files.incidents())
        .and_then(|store| store.newest(OFFERED, usable))
        .map_err(|err| format!("Could not read the saved incidents: {err}"))?;
    Ok(found
        .into_iter()
        .map(|incident| PastIncident {
            started: incident.started,
            title: incident.headline(),
            saved: saved(&incident).map(|assessed| assessed.result.clone()),
            id: incident.id,
        })
        .collect())
}

/// Asks about a saved incident again.
pub async fn again(files: Files, id: &str, ai: Ai, texts: Texts) -> Result<Assessment, String> {
    let incident = Store::open(files.incidents())
        .and_then(|store| store.load(id))
        .map_err(|err| format!("Could not read that incident: {err}"))?;
    if !usable(&incident) {
        return Err("That incident cannot be tried.".into());
    }
    let (evidence, stills) = match saved(&incident).filter(|saved| !saved.stills.is_empty()) {
        Some(saved) => (saved.evidence.clone(), saved.stills.clone()),
        None => (
            assess::evidence(&incident, incident.ended.unwrap_or(incident.started)),
            assess::choose(&incident),
        ),
    };
    let turn = assess::take_turn(&files, now()).map_err(assess::Refused::explain)?;
    Ok(
        assess::assess(turn, ai, files, texts, incident.id, evidence, stills)
            .await
            .result,
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::security::{
        Provider, Threat,
        incident::{Engine, Still},
        store::TestDir,
        testing::{request, server},
    };

    #[test]
    fn a_past_incident_is_asked_about_again_and_left_as_it_was() {
        tauri::async_runtime::block_on(async {
            let dir = TestDir::new();
            let files = Files::at(&dir.0);
            assert!(list(&files).unwrap().is_empty());
            let store = Store::open(files.incidents()).unwrap();
            let mut engine = Engine::default();
            engine.request(&["yard".into()], &request("Gate beam"), 1000, || {
                "1000-ab".into()
            });
            let mut incident = engine.take_changed().remove(0);
            let token = store.save_still("1000-ab", b"old picture").unwrap();
            let still = Still {
                token,
                camera: "yard".into(),
                shows: 1000,
                saved: 1000,
            };
            incident.stills = vec![still.clone()];
            store.save(&incident).unwrap();
            assert!(list(&files).unwrap().is_empty(), "still open");
            incident.ended = Some(1200);
            incident.assessments = vec![
                Assessed {
                    result: Assessment {
                        threat: Some(Threat::High),
                        ..Assessment::failed(1010, "It was dark.".into(), "Old".into())
                    },
                    evidence: "what was known at 1010".into(),
                    stills: vec![still],
                },
                Assessed {
                    result: Assessment::failed(1100, "No answer.".into(), "Old".into()),
                    evidence: String::new(),
                    stills: Vec::new(),
                },
            ];
            store.save(&incident).unwrap();
            let listed = list(&files).unwrap();
            assert_eq!(listed[0].title, "Gate beam");
            assert_eq!(listed[0].saved.as_ref().unwrap().why, "It was dark.");

            let answer =
                r#"{"seen":"A cat.","why":"Cats are normal.","threat":"none","confidence":"high"}"#;
            let reply = json!({ "choices": [{ "message": { "content": answer } }] });
            let (url, mut asked) = server(move |_| reply.to_string().into_bytes()).await;
            let ai = Ai {
                provider: Provider::Ollama,
                model: "eyes-1".into(),
                url,
                key: String::new(),
            };
            let texts = Texts {
                instructions: "New instructions".into(),
                normal: "A cat".into(),
            };
            let result = again(files.clone(), "1000-ab", ai, texts).await.unwrap();
            assert_eq!(result.threat, Some(Threat::None));
            let asked = asked.recv().await.unwrap();
            assert!(asked.contains("New instructions"));
            assert!(asked.contains("what was known at 1010"));
            assert_eq!(store.load("1000-ab").unwrap(), incident);
            assert_eq!(assess::count(&files, now()), 1);
        });
    }
}
