use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    DiagramActor, DiagramPlace, PlaceKind,
    assess::{line, local},
    report::{Report, number},
};

const COLUMNS: u8 = 3;
const ROWS: u8 = 5;
const PLACES: usize = 12;
const ACTORS: usize = 6;
const STEPS: usize = 8;
const NAME: usize = 40;
const TEXT: usize = 90;
const DAY: u64 = 24 * 60 * 60;
const SLACK: u64 = 10 * 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Step {
    pub at: u64,
    pub actor: Option<usize>,
    pub place: usize,
    pub text: String,
    pub seen: bool,
    pub cites: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diagram {
    pub places: Vec<DiagramPlace>,
    pub actors: Vec<DiagramActor>,
    pub steps: Vec<Step>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Drawn {
    places: Vec<DrawnPlace>,
    actors: Vec<DrawnActor>,
    steps: Vec<DrawnStep>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DrawnPlace {
    id: String,
    name: String,
    kind: PlaceKind,
    column: i64,
    row: i64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DrawnActor {
    id: String,
    name: String,
    cite: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DrawnStep {
    at: String,
    actor: String,
    place: String,
    text: String,
    seen: bool,
    cites: Vec<String>,
}

pub(super) fn object(properties: Value) -> Value {
    let names: Vec<&String> = properties
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, _)| name)
        .collect();
    json!({
        "type": "object",
        "required": names,
        "additionalProperties": false,
        "properties": properties,
    })
}

pub fn schema() -> Value {
    let text = json!({ "type": "string" });
    let list = |items: Value| json!({ "type": "array", "items": items });
    object(json!({
        "places": list(object(json!({
            "id": text,
            "name": { "type": "string", "description": "One to three words." },
            "kind": { "type": "string", "enum": ["outside", "gate", "open", "building"] },
            "column": { "type": "integer", "description": "1 to 3." },
            "row": { "type": "integer", "description": "1 to 5, 1 at the top." },
        }))),
        "actors": list(object(json!({ "id": text, "name": text, "cite": text }))),
        "steps": list(object(json!({
            "at": { "type": "string", "description": "HH:MM:SS" },
            "actor": text,
            "place": text,
            "text": text,
            "seen": { "type": "boolean" },
            "cites": list(text.clone()),
        }))),
    }))
}

pub(super) fn short(text: &str, most: usize) -> String {
    let text = line(text);
    let text = text.trim_end_matches('.');
    if text.chars().count() > most {
        let cut: String = text.chars().take(most - 1).collect();
        format!("{}…", cut.trim_end())
    } else {
        text.into()
    }
}

fn seconds(time: &str) -> Option<u64> {
    let mut parts = time.trim().split(':').map(str::parse::<u64>);
    let hour = parts.next()?.ok()?;
    let minute = parts.next()?.ok()?;
    let second = parts.next().unwrap_or(Ok(0)).ok()?;
    let fits = hour < 24 && minute < 60 && second < 60 && parts.next().is_none();
    fits.then_some(hour * 3600 + minute * 60 + second)
}

pub(super) fn moment(time: &str, from: u64, to: u64) -> Option<u64> {
    let begun = seconds(&local(from, "%H:%M:%S"))?;
    let after = (seconds(time)? + DAY - begun) % DAY;
    if after >= DAY - SLACK {
        return from.checked_sub(DAY - after);
    }
    Some(from + after).filter(|at| *at <= to + SLACK)
}

fn laid_out(drawn: Vec<DrawnPlace>) -> Vec<(String, DiagramPlace)> {
    let shift = i64::from(drawn.iter().any(|place| place.column < 1));
    let rows: BTreeSet<i64> = drawn.iter().map(|place| place.row).collect();
    let mut taken: BTreeSet<(u8, u8)> = BTreeSet::new();
    let mut places: Vec<(String, DiagramPlace)> = Vec::new();
    for place in drawn {
        let name = short(&place.name, NAME);
        if name.is_empty() || places.len() == PLACES || places.iter().any(|(id, _)| *id == place.id)
        {
            continue;
        }
        let rank = rows.iter().position(|row| *row == place.row).unwrap_or(0) + 1;
        let row = u8::try_from(rank).unwrap_or(ROWS).min(ROWS);
        let column = (place.column + shift).clamp(1, i64::from(COLUMNS)) as u8;
        let free = (row..=ROWS)
            .chain((1..row).rev())
            .flat_map(|row| {
                let mut columns: Vec<u8> = (1..=COLUMNS).collect();
                columns.sort_by_key(|other| other.abs_diff(column));
                columns.into_iter().map(move |column| (row, column))
            })
            .find(|cell| !taken.contains(cell));
        let Some((row, column)) = free else { continue };
        taken.insert((row, column));
        places.push((
            place.id,
            DiagramPlace {
                name,
                kind: place.kind,
                column,
                row,
            },
        ));
    }
    let left = places.iter().map(|(_, place)| place.column).min();
    for (_, place) in &mut places {
        place.column -= left.unwrap_or(1) - 1;
    }
    places
}

impl Drawn {
    pub fn checked(self, report: &Report) -> Option<Diagram> {
        let places = laid_out(self.places);
        let actors: Vec<(String, DiagramActor)> = self
            .actors
            .into_iter()
            .map(|actor| {
                let picture = report.pictured(&actor.cite);
                let name = short(&actor.name, NAME);
                (actor.id, DiagramActor { name, picture })
            })
            .filter(|(id, actor)| !id.is_empty() && !actor.name.is_empty())
            .take(ACTORS)
            .collect();
        let mut steps: Vec<Step> = self
            .steps
            .into_iter()
            .filter_map(|step| {
                let place = places.iter().position(|(id, _)| *id == step.place)?;
                let actor = match step.actor.trim() {
                    "" => None,
                    known => Some(actors.iter().position(|(id, _)| id == known)?),
                };
                let cites = report.cites(step.cites);
                let at = moment(&step.at, report.from, report.to)
                    .or_else(|| cites.iter().find_map(|id| time_of(report, id)))?;
                let text = short(&step.text, TEXT);
                (!text.is_empty()).then_some(Step {
                    at,
                    actor,
                    place,
                    text,
                    seen: step.seen && !cites.is_empty(),
                    cites,
                })
            })
            .collect();
        steps.sort_by_key(|step| step.at);
        steps.truncate(STEPS);
        if steps.is_empty() {
            return None;
        }
        let used: Vec<usize> = (0..actors.len())
            .filter(|actor| steps.iter().any(|step| step.actor == Some(*actor)))
            .collect();
        for step in &mut steps {
            step.actor = step
                .actor
                .and_then(|actor| used.iter().position(|other| *other == actor));
        }
        Some(Diagram {
            places: places.into_iter().map(|(_, place)| place).collect(),
            actors: actors
                .into_iter()
                .enumerate()
                .filter(|(index, _)| used.contains(index))
                .map(|(_, (_, actor))| actor)
                .collect(),
            steps,
        })
    }
}

fn time_of(report: &Report, id: &str) -> Option<u64> {
    match number(id, 'P') {
        Some(at) => report.stills.get(at).map(|still| still.shows),
        None => report.events.get(number(id, 'E')?).map(|event| event.at),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::security::report::tests::{finished, followed};

    const DRAWN: &str = r#"{
        "places":[
            {"id":"street","name":"Street","kind":"outside","column":2,"row":0},
            {"id":"gate","name":"Front gate.","kind":"gate","column":2,"row":2},
            {"id":"post","name":"Gatepost","kind":"gate","column":2,"row":2},
            {"id":"gate","name":"Again","kind":"gate","column":1,"row":2},
            {"id":"shed","name":"Tool shed","kind":"building","column":9,"row":7}],
        "actors":[
            {"id":"dog","name":"Dog","cite":"C1"},
            {"id":"a","name":"Person in a coat","cite":"C1"}],
        "steps":[
            {"at":"@2","actor":"a","place":"gate","text":"Walks in","seen":true,"cites":["P1"]},
            {"at":"@1","actor":"a","place":"street","text":"Arrives.","seen":true,"cites":["P1"]},
            {"at":"@2","actor":"","place":"gate","text":"Opens","seen":true,"cites":[]},
            {"at":"25:99","actor":"a","place":"shed","text":"Goes on","seen":true,"cites":["P2"]},
            {"at":"later","actor":"a","place":"shed","text":"Guess","seen":false,"cites":[]},
            {"at":"@2","actor":"ghost","place":"gate","text":"Haunts","seen":true,"cites":["P1"]},
            {"at":"@2","actor":"a","place":"moon","text":"Lands","seen":true,"cites":["P1"]}]}"#;

    pub fn drawn(from: u64) -> String {
        let hour = |at| local(at, "%H:%M:%S");
        DRAWN
            .replace("@1", &hour(from + 5))
            .replace("@2", &hour(from + 65))
    }

    pub fn diagram() -> Diagram {
        let report = finished();
        let drawn: Drawn = serde_json::from_str(&drawn(report.from)).unwrap();
        drawn.checked(&report).unwrap()
    }

    #[test]
    fn a_diagram_keeps_only_what_the_report_can_support() {
        let report = followed();
        let drawn: Drawn = serde_json::from_str(&drawn(report.from)).unwrap();
        let diagram = drawn.checked(&report).unwrap();
        let cells: Vec<_> = diagram
            .places
            .iter()
            .map(|place| (place.name.as_str(), place.column, place.row))
            .collect();
        assert_eq!(
            cells,
            [
                ("Street", 2, 1),
                ("Front gate", 2, 2),
                ("Gatepost", 1, 2),
                ("Tool shed", 3, 3)
            ]
        );
        assert_eq!(diagram.actors.len(), 1, "a dog that does nothing");
        assert_eq!(diagram.actors[0].picture, report.pictured("C1"));
        let steps: Vec<_> = diagram
            .steps
            .iter()
            .map(|step| {
                (
                    step.at,
                    step.actor,
                    step.place,
                    step.text.as_str(),
                    step.seen,
                )
            })
            .collect();
        assert_eq!(
            steps,
            [
                (report.from + 5, Some(0), 0, "Arrives", true),
                (report.from + 65, Some(0), 1, "Walks in", true),
                (report.from + 65, None, 1, "Opens", false),
                (report.stills[1].shows, Some(0), 3, "Goes on", true),
            ]
        );
    }

    #[test]
    fn an_empty_first_column_is_left_out() {
        let mut drawn: Drawn = serde_json::from_str(&drawn(finished().from)).unwrap();
        drawn.places.retain(|place| place.id != "post");
        let diagram = drawn.checked(&finished()).unwrap();
        let columns: Vec<_> = diagram.places.iter().map(|place| place.column).collect();
        assert_eq!(columns, [1, 1, 2]);
    }

    #[test]
    fn a_diagram_without_steps_is_none() {
        let mut empty: Drawn = serde_json::from_str(DRAWN).unwrap();
        empty.steps.clear();
        assert!(empty.checked(&finished()).is_none());
    }

    #[test]
    fn a_time_after_midnight_belongs_to_the_next_day() {
        let midnight = (0..48)
            .map(|hour| 1_797_900_000 - 1_797_900_000 % 3600 + hour * 3600)
            .find(|at| local(*at, "%H") == "00")
            .unwrap();
        let from = midnight - 60;
        let to = midnight + 300;
        assert_eq!(moment("00:01:30", from, to), Some(midnight + 90));
        assert_eq!(
            moment("23:58:00", from, to),
            Some(from - 60),
            "a little early"
        );
        assert_eq!(moment("12:00:00", from, to), None);
    }
}
