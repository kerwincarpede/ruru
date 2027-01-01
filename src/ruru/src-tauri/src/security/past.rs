use serde_json::{Value, json};

use super::{
    Assessment, PastIncident,
    ai::Ai,
    assess::{self, Texts},
    config::Files,
    home::Home,
    incident::{Assessed, Incident},
    now,
    store::Store,
};

const OFFERED: usize = 50;

fn saved(incident: &Incident) -> Option<&Assessed> {
    let newest = || incident.assessments.iter().rev();
    newest()
        .find(|assessed| assessed.result.threat.is_some())
        .or_else(|| newest().find(|assessed| !assessed.stills.is_empty()))
}

fn without_unchosen(evidence: &str, incident: &Incident, at: u64, home: &Home) -> String {
    let Ok(mut details) = serde_json::from_str::<Value>(evidence) else {
        return evidence.into();
    };
    if !details["home_sensors"].is_object() {
        return evidence.into();
    }
    let mut changes = incident.activity.clone();
    changes.retain(|change| change.at <= at);
    details["home_sensors"] = json!({ "changes": home.told(&changes) });
    details.to_string()
}

fn usable(incident: &Incident) -> bool {
    !incident.is_open() && !incident.stills.is_empty()
}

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

pub async fn again(files: Files, id: &str, ai: Ai, texts: Texts) -> Result<Assessment, String> {
    let incident = Store::open(files.incidents())
        .and_then(|store| store.load(id))
        .map_err(|err| format!("Could not read that incident: {err}"))?;
    if !usable(&incident) {
        return Err("That incident cannot be tried.".into());
    }
    let (evidence, stills) = match saved(&incident).filter(|saved| !saved.stills.is_empty()) {
        Some(saved) => {
            let home = files.config()?.home;
            let evidence = without_unchosen(&saved.evidence, &incident, saved.result.at, &home);
            (evidence, saved.stills.clone())
        }
        None => (
            assess::evidence(&incident, incident.ended.unwrap_or(incident.started)),
            assess::choose(&incident, |_| true),
        ),
    };
    let turn = assess::take_turn(&files, now()).map_err(assess::Refused::explain)?;
    Ok(
        assess::try_again(turn, ai, files, texts, incident.id, evidence, stills)
            .await
            .result,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        Provider, Threat,
        home::Change,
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
                close: false,
            };
            incident.stills = vec![still.clone()];
            store.save(&incident).unwrap();
            assert!(list(&files).unwrap().is_empty(), "still open");
            incident.ended = Some(1200);
            incident.assessments = vec![
                Assessed {
                    about: None,
                    result: Assessment {
                        threat: Some(Threat::High),
                        ..Assessment::failed(1010, "It was dark.".into(), "Old".into())
                    },
                    evidence: "what was known at 1010".into(),
                    stills: vec![still],
                },
                Assessed {
                    about: None,
                    result: Assessment::failed(1100, "No answer.".into(), "Old".into()),
                    evidence: String::new(),
                    stills: Vec::new(),
                },
            ];
            store.save(&incident).unwrap();
            let listed = list(&files).unwrap();
            assert_eq!(listed[0].title, "Gate beam");
            assert_eq!(listed[0].saved.as_ref().unwrap().why, "It was dark.");

            let answer = crate::security::testing::answer("no", "none").to_string();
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
            let cost = crate::security::spent::cost(&files, "1000-ab").unwrap();
            assert_eq!(cost.questions, 0, "a try is not the incident's");
        });
    }

    #[test]
    fn a_sensor_no_longer_chosen_is_left_out_when_asking_again() {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request("Gate beam"), 1000, || "a".into());
        let mut incident = engine.take_changed().remove(0);
        let change = |id: &str, what: &str, at| Change {
            id: id.into(),
            at,
            what: what.into(),
            state: "open".into(),
        };
        incident.activity = vec![
            change("cover.gate", "Gate", 990),
            change("lock.shed", "Shed", 995),
            change("cover.gate", "Later", 1100),
        ];
        let home = Home {
            entities: vec!["cover.gate".into()],
            ..Home::default()
        };
        let saved = json!({ "time_now": "noon", "home_sensors": {
            "changes": [], "states_now": [{ "sensor": "Shed", "state": "open" }],
        } });
        let told = without_unchosen(&saved.to_string(), &incident, 1010, &home);
        assert!(told.contains("noon") && told.contains("Gate"));
        assert!(!told.contains("Shed") && !told.contains("Later"));
    }
}
