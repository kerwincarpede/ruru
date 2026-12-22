//! How Ruru is doing, for the browser's Home page.

use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{
    mqtt::{MqttState, WallHealth},
    security::{self, AgentHealth},
    settings::{self, SharedSettings},
};

/// When Ruru started.
pub struct Started(Instant);

impl Started {
    pub fn now() -> Self {
        Self(Instant::now())
    }
}

/// What Home shows. Whether there is an update is asked for on its own,
/// since that goes to GitHub.
///
/// Mirrored by `RuruStatus` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuruStatus {
    /// The version running now, which an update changes under an open page.
    version: String,
    /// How long Ruru has been running, in seconds.
    up: u64,
    wall: WallHealth,
    /// Whether the broker is connected. `None` while the connection is off.
    home_assistant: Option<bool>,
    /// `None` where the security agent is not available.
    agent: Option<AgentHealth>,
}

/// How Ruru is doing now.
pub async fn read(app: &AppHandle) -> RuruStatus {
    let agent = security::health().await;
    let enabled = settings::lock(&app.state::<SharedSettings>())
        .current()
        .mqtt
        .enabled;
    let (wall, connected) = app.state::<MqttState>().health();
    RuruStatus {
        version: crate::app_version(app.package_info()),
        up: app.state::<Started>().0.elapsed().as_secs(),
        wall,
        home_assistant: enabled.then_some(connected),
        agent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_serialises_as_the_page_expects() {
        let status = RuruStatus {
            version: "1.2.3".into(),
            up: 60,
            wall: WallHealth::default(),
            home_assistant: Some(false),
            agent: Some(AgentHealth::default()),
        };
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "version": "1.2.3",
                "up": 60,
                "wall": { "reported": false, "cameras": 0, "shown": false, "streams": false, "problems": [], "recovered": [] },
                "homeAssistant": false,
                "agent": { "enabled": false, "running": false, "connected": false, "analysis": false, "message": null },
            })
        );
    }
}
