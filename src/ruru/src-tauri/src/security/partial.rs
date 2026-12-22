//! What can already be read of a JSON object that is still being written.

/// The object `text` begins, closed after the last member, or element of a
/// list in it, that is finished. `None` before the first of them.
pub fn finished(text: &str) -> Option<String> {
    let mut open: Vec<char> = Vec::new();
    let mut end: Option<(usize, String)> = None;
    let (mut quoted, mut escaped, mut value) = (false, false, false);
    for (at, c) in text.char_indices() {
        // Whether a value ends with this character.
        let mut done = false;
        if quoted {
            match c {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => {
                    quoted = false;
                    // A member's name is not one.
                    done = value || open.last() == Some(&']');
                }
                _ => {}
            }
        } else {
            match c {
                '"' => quoted = true,
                '{' => {
                    open.push('}');
                    value = false;
                }
                '[' => open.push(']'),
                '}' | ']' => {
                    if open.pop() != Some(c) {
                        break;
                    }
                    done = true;
                }
                ':' => value = true,
                ',' => value = false,
                _ => {}
            }
        }
        // Deeper than a list in the object, what holds it is not finished.
        if done && open.len() <= 2 {
            end = Some((at + c.len_utf8(), open.iter().rev().collect()));
            if open.is_empty() {
                break;
            }
        }
    }
    let (end, closing) = end?;
    Some(format!("{}{closing}", &text[..end]))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn every_beginning_gives_what_is_finished_in_it() {
        let whole = json!({
            "a": [{ "text": "One, \"two\": [é}", "cites": ["P1", "E2"] }, { "text": "x\\", "cites": [] }],
            "b": ["First.", "Second."],
            "c": "low",
        });
        let text = whole.to_string();
        let mut lengths = Vec::new();
        for end in (0..=text.len()).filter(|end| text.is_char_boundary(*end)) {
            let Some(closed) = finished(&text[..end]) else {
                assert!(lengths.is_empty());
                continue;
            };
            let read: Value = serde_json::from_str(&closed).expect(&closed);
            let count = |name: &str| read[name].as_array().map_or(0, Vec::len);
            for name in ["a", "b"] {
                for at in 0..count(name) {
                    assert_eq!(read[name][at], whole[name][at], "only whole ones");
                }
            }
            lengths.push((count("a"), count("b"), read["c"].is_string()));
        }
        assert!(lengths.is_sorted(), "nothing is taken back");
        lengths.dedup();
        assert_eq!(
            lengths,
            [
                (1, 0, false),
                (2, 0, false),
                (2, 1, false),
                (2, 2, false),
                (2, 2, true)
            ]
        );
    }

    #[test]
    fn what_is_not_an_object_gives_nothing_that_can_be_read() {
        assert_eq!(finished(""), None);
        assert_eq!(finished("Here is the report"), None);
        assert_eq!(finished("{\"a"), None);
        assert_eq!(finished("}"), None);
    }
}
