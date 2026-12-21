//! Sending to the owner's Gotify server. Gotify cannot store pictures or
//! edit messages, so pictures are links.

use std::time::Duration;

use serde_json::{Value, json};

use super::incident::Outgoing;

const TIMEOUT: Duration = Duration::from_secs(10);

/// Where messages go.
#[derive(Clone, PartialEq, Eq)]
pub struct Gotify {
    pub url: String,
    pub token: String,
}

/// The body Gotify takes for `message`, with its stills linked under `links`.
pub fn payload(message: &Outgoing, links: Option<&str>) -> Value {
    let pictures: Vec<String> = links
        .map(|base| {
            message
                .pictures
                .iter()
                .map(|token| super::links::address(base, token))
                .collect()
        })
        .unwrap_or_default();
    let mut text = message.body.clone();
    for picture in &pictures {
        text.push_str(&format!("\n\n![Camera picture]({picture})"));
    }
    let mut extras = json!({ "client::display": { "contentType": "text/markdown" } });
    if let Some(first) = pictures.first() {
        extras["client::notification"] = json!({
            "bigImageUrl": first,
            "click": { "url": first },
        });
    }
    json!({
        "title": message.title,
        "message": text,
        "priority": message.priority,
        "extras": extras,
    })
}

/// Posts one message.
pub async fn send(client: &reqwest::Client, gotify: &Gotify, body: &Value) -> Result<(), String> {
    let response = client
        .post(format!("{}/message", gotify.url))
        .header("X-Gotify-Key", &gotify.token)
        .header("Content-Type", "application/json")
        .timeout(TIMEOUT)
        .body(body.to_string())
        .send()
        .await
        .map_err(|err| format!("Could not reach Gotify: {}", err.without_url()))?;
    match response.status().as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err("Gotify refused the application token.".into()),
        status => Err(format!("Gotify answered with HTTP {status}.")),
    }
}

/// The message behind **Test**.
pub fn test_payload() -> Value {
    json!({
        "title": "Ruru security agent",
        "message": "This is a test. Alerts will arrive here.",
        "priority": 8,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{
        incident::Engine,
        testing::{answer_once, request},
    };

    fn message() -> Outgoing {
        let mut engine = Engine::default();
        engine.request(&["yard".into()], &request("Gate beam"), 1000, || "a".into());
        engine.tick(1006, true);
        let mut message = engine.start_send(1006).unwrap().2;
        message.pictures = vec!["t1".into(), "t2".into()];
        message
    }

    #[test]
    fn pictures_are_linked_only_when_a_link_address_is_set() {
        let linked = payload(&message(), Some("http://wall:8790"));
        assert_eq!(linked["priority"], 8);
        assert_eq!(linked["title"], "Gate beam");
        assert_eq!(
            linked["extras"]["client::notification"]["bigImageUrl"],
            "http://wall:8790/s/t1.jpg"
        );
        let text = linked["message"].as_str().unwrap();
        assert!(text.contains("![Camera picture](http://wall:8790/s/t2.jpg)"));
        let plain = payload(&message(), None);
        assert!(plain["extras"].get("client::notification").is_none());
        assert!(!plain["message"].as_str().unwrap().contains("!["));
    }

    #[test]
    fn a_message_is_posted_with_the_token_and_refusals_are_explained() {
        tauri::async_runtime::block_on(async {
            let client = crate::frigate::client().unwrap();
            let (url, seen) = answer_once("200 OK", b"{}").await;
            let gotify = Gotify {
                url,
                token: "secret".into(),
            };
            send(&client, &gotify, &test_payload()).await.unwrap();
            let seen = seen.await.unwrap();
            assert!(seen.starts_with("POST /message HTTP/1.1"));
            assert!(seen.to_lowercase().contains("x-gotify-key: secret"));

            let (url, _seen) = answer_once("401 Unauthorized", b"").await;
            let gotify = Gotify { url, ..gotify };
            let error = send(&client, &gotify, &test_payload()).await.unwrap_err();
            assert_eq!(error, "Gotify refused the application token.");
        });
    }
}
