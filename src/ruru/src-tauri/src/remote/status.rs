use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{
    mqtt::{MqttState, WallHealth},
    security::{self, AgentHealth},
    settings::{self, SharedSettings},
};

pub struct Started(Instant);

impl Started {
    pub fn now() -> Self {
        Self(Instant::now())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuruStatus {
    version: String,
    up: u64,
    wall: WallHealth,
    home_assistant: Option<bool>,
    agent: Option<AgentHealth>,
}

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
