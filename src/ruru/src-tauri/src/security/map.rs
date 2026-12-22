use super::diagram::Diagram;

const WIDTH: usize = 210;
const HEIGHT: usize = 76;
const GAP: usize = 14;
const DOT: usize = 10;

fn corner(column: u8, row: u8) -> (usize, usize) {
    let step = |index: u8, size: usize| usize::from(index.max(1) - 1) * (size + GAP) + GAP;
    (step(column, WIDTH), step(row, HEIGHT))
}

pub fn svg(diagram: &Diagram) -> String {
    let rows = diagram.places.iter().map(|place| place.row).max();
    let columns = diagram.places.iter().map(|place| place.column).max();
    let (width, _) = corner(columns.unwrap_or(1) + 1, 1);
    let (_, height) = corner(1, rows.unwrap_or(1) + 1);
    let mut out = format!(
        "<svg class=\"map\" width=\"{width}\" viewBox=\"0 0 {width} {height}\" role=\"img\" aria-label=\"A map of what happened. The steps are listed below.\">"
    );
    let (mut boxes, mut names) = (String::new(), String::new());
    for place in &diagram.places {
        let (x, y) = corner(place.column, place.row);
        boxes.push_str(&format!(
            "<rect x=\"{x}\" y=\"{y}\" width=\"{WIDTH}\" height=\"{HEIGHT}\" rx=\"8\"/>"
        ));
        names.push_str(&format!(
            "<text x=\"{}\" y=\"{}\">{}</text>",
            x + WIDTH / 2,
            y + 24,
            super::render::escape(&place.name),
        ));
    }
    let dots: Vec<(usize, usize)> = diagram
        .steps
        .iter()
        .enumerate()
        .map(|(index, step)| {
            let here = |upto: usize| {
                diagram.steps[..upto]
                    .iter()
                    .filter(|other| other.place == step.place)
                    .count()
            };
            let (x, y) = diagram
                .places
                .get(step.place)
                .map_or((GAP, GAP), |place| corner(place.column, place.row));
            let all = here(diagram.steps.len());
            let across = (here(index) * 2 + 1) * WIDTH / (all * 2).max(1);
            (x + across, y + HEIGHT - 24)
        })
        .collect();
    let mut ways = String::new();
    for (index, step) in diagram.steps.iter().enumerate() {
        let before = diagram.steps[..index]
            .iter()
            .rposition(|other| other.actor.is_some() && other.actor == step.actor);
        if let Some(before) = before {
            let ((from_x, from_y), (to_x, to_y)) = (dots[before], dots[index]);
            let guess = if step.seen { "" } else { " guess" };
            ways.push_str(&format!(
                "<path class=\"way{guess}\" d=\"M{from_x} {from_y}L{to_x} {to_y}\"/>"
            ));
        }
    }
    let numbers: String = dots
        .iter()
        .enumerate()
        .map(|(index, (x, y))| {
            format!(
                "<circle cx=\"{x}\" cy=\"{y}\" r=\"{DOT}\"/><text class=\"step\" x=\"{x}\" y=\"{}\">{}</text>",
                y + 5,
                index + 1
            )
        })
        .collect();
    out.push_str(&boxes);
    out.push_str(&ways);
    out.push_str(&names);
    out.push_str(&numbers);
    out.push_str("</svg>");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::diagram::tests::diagram;

    #[test]
    fn the_map_numbers_each_step_and_joins_an_actor_s() {
        let mut diagram = diagram();
        diagram.places[0].name = "<b>Street".into();
        diagram.steps[1].seen = false;
        let svg = svg(&diagram);
        assert_eq!(svg.matches("<rect").count(), 4);
        assert_eq!(svg.matches("<circle").count(), 4);
        assert_eq!(svg.matches("class=\"way").count(), 2);
        assert_eq!(svg.matches("way guess").count(), 1);
        assert!(svg.contains("&lt;b&gt;Street") && !svg.contains("<b>"));
        assert!(!svg.contains("style="), "the page's policy refuses it");
    }
}
