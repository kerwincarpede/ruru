//! The opt-in security agent: a service of its own, apart from the wall,
//! that sends a picture and updates while an incident is going on. The wall
//! only edits its settings. Ubuntu's `.deb` brings the service; elsewhere the
//! agent is not offered.

#[cfg(target_os = "linux")]
mod agent;
#[cfg(target_os = "linux")]
mod config;
#[cfg(target_os = "linux")]
mod frigate;
#[cfg(target_os = "linux")]
mod gotify;
#[cfg(target_os = "linux")]
mod incident;
#[cfg(target_os = "linux")]
mod links;
#[cfg(target_os = "linux")]
mod setup;
#[cfg(target_os = "linux")]
mod store;
#[cfg(all(test, target_os = "linux"))]
mod testing;
#[cfg(target_os = "linux")]
mod wire;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::settings::SharedSettings;

#[cfg(not(target_os = "linux"))]
const UNSUPPORTED: &str = "The security agent needs Ruru’s Ubuntu .deb.";

/// Runs the service, or its one-off test, when this process was started as
/// one.
#[cfg(target_os = "linux")]
pub fn dispatch() -> Option<Result<(), String>> {
    match std::env::args().nth(1).as_deref() {
        Some("--security-agent") => Some(config::Files::locate().and_then(agent::run)),
        Some("--security-agent-test") => Some(setup::run_test()),
        _ => None,
    }
}

/// The time in Unix seconds.
#[cfg(target_os = "linux")]
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Whether this copy of Ruru brings the service.
pub fn supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        setup::supported()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// The agent's settings and how it is doing. The Gotify token stays in Rust.
///
/// Mirrored by `SecurityAgent` in `src/app/api.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityAgent {
    supported: bool,
    enabled: bool,
    running: bool,
    /// The service is connected to the broker.
    connected: bool,
    message: Option<String>,
    /// Frigate's reviews open incidents. Home Assistant changes it too.
    analysis: bool,
    /// Empty for every camera.
    cameras: Vec<String>,
    alerts: bool,
    detections: bool,
    gotify_url: String,
    gotify_token_saved: bool,
    link_address: String,
}

/// The agent's settings as the page sends them.
///
/// Mirrored by `SecurityInput` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct SecurityInput {
    enabled: bool,
    /// `None` when the page did not change it, so a change made in Home
    /// Assistant meanwhile stays.
    analysis: Option<bool>,
    cameras: Vec<String>,
    alerts: bool,
    detections: bool,
    gotify_url: String,
    /// `None` keeps the saved token.
    gotify_token: Option<String>,
    link_address: String,
}

/// Runs blocking work on the agent's files off the main thread.
#[cfg(target_os = "linux")]
async fn blocking<T: Send + 'static>(
    work: impl FnOnce(config::Files) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(config::Files::locate()?))
        .await
        .map_err(|err| err.to_string())?
}

/// The agent's settings and state, for Settings › Security agent.
#[tauri::command]
pub async fn security_agent() -> Result<SecurityAgent, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(|files| setup::describe(&files)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(SecurityAgent::default())
    }
}

/// Saves the agent's settings and turns its service on or off.
#[tauri::command]
pub async fn save_security_agent(
    store: State<'_, SharedSettings>,
    input: SecurityInput,
) -> Result<SecurityAgent, String> {
    #[cfg(target_os = "linux")]
    {
        let settings = crate::settings::lock(&store).current().clone();
        blocking(move |files| {
            setup::save(&files, &settings, input)?;
            setup::describe(&files)
        })
        .await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (store, input);
        Err(UNSUPPORTED.into())
    }
}

/// Sends a test message to Gotify, from a unit with the service's limits. A
/// missing token uses the saved one.
#[tauri::command]
pub async fn test_security_gotify(url: String, token: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::test_gotify(&files, &url, token)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (url, token);
        Err(UNSUPPORTED.into())
    }
}

/// Hands the wall's changed Frigate address or Home Assistant connection to
/// the agent. A failure is logged; the change itself is already saved.
pub async fn follow(settings: crate::settings::Settings) {
    #[cfg(target_os = "linux")]
    if let Err(err) = blocking(move |files| setup::follow(&files, &settings)).await {
        eprintln!("Ruru: the security agent keeps its old connection: {err}");
    }
    #[cfg(not(target_os = "linux"))]
    let _ = settings;
}
