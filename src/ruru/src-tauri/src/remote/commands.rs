//! What a browser may ask for. Only these: host controls, reboot approval,
//! the security agent's settings and remote access itself stay on Ruru's
//! computer.

use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::status;
use crate::{
    frigate,
    mqtt::{self, MqttInput},
    security::{self, Verdict},
    settings::{self, DynamicWall, SavedLayout, SharedSettings, UpdateChannel, WallOptions},
    update,
};

/// The event the wall hears, with the settings, after a browser changed them.
pub const SETTINGS_EVENT: &str = "settings-changed";
/// The event the wall hears, with a [`LayoutChange`], after a browser
/// arranged it. Apart from the settings, so no other save can put back a
/// layout the wall has just changed itself.
pub const LAYOUT_EVENT: &str = "layout-changed";

const PASSWORD_AGAIN: &str =
    "Enter the MQTT password again. It is needed when you change the broker, port or TLS remotely.";

/// Mirrored by `LayoutChange` in `src/app/api.ts`.
#[derive(Clone, Serialize)]
struct LayoutChange {
    server: String,
    layout: SavedLayout,
}

/// One request, by the name and arguments the page would use in Ruru's own
/// window. Mirrored by the calls `src/app/bridge.ts` makes.
#[derive(Deserialize)]
#[serde(tag = "name", content = "args", rename_all = "snake_case")]
pub enum Request {
    AppInfo,
    GetSettings,
    TestFrigate {
        url: String,
    },
    FrigateCameras {
        url: String,
    },
    SaveFrigateUrl {
        url: String,
    },
    TestMqtt {
        input: MqttInput,
        password: Option<String>,
    },
    SaveMqtt {
        input: MqttInput,
        password: Option<String>,
    },
    SaveWallOptions {
        options: WallOptions,
    },
    SaveDynamicWall {
        options: WallOptions,
        server: Option<String>,
        dynamic: DynamicWall,
    },
    /// `before` is the saved layout the browser started from.
    ReplaceLayout {
        server: String,
        before: Option<SavedLayout>,
        layout: SavedLayout,
    },
    #[serde(rename_all = "camelCase")]
    SetFullScreen {
        full_screen: bool,
    },
    RuruStatus,
    SetUpdateChannel {
        channel: UpdateChannel,
    },
    SetAutoUpdate {
        enabled: bool,
    },
    FakeUpdate,
    CheckUpdate,
    InstallUpdate,
    InstallState,
    SecurityIncidents,
    SecurityIncident {
        id: String,
    },
    RespondToIncident {
        id: String,
        response: Verdict,
    },
    DeleteSecurityReport {
        id: String,
    },
}

impl Request {
    /// Reads a request, or `None` when a browser may not make it or its
    /// arguments are wrong.
    pub fn parse(name: &str, args: Value) -> Option<Self> {
        let mut request = serde_json::json!({ "name": name });
        if args.as_object().is_some_and(|args| !args.is_empty()) {
            request["args"] = args;
        }
        serde_json::from_value(request).ok()
    }

    /// The wall needs to hear about the settings afterwards.
    fn changes_settings(&self) -> bool {
        matches!(
            self,
            Self::SaveFrigateUrl { .. }
                | Self::SaveMqtt { .. }
                | Self::SaveWallOptions { .. }
                | Self::SaveDynamicWall { .. }
                | Self::SetUpdateChannel { .. }
                | Self::SetAutoUpdate { .. }
        )
    }
}

/// How an install a browser started is going. Installing takes longer than a
/// proxy waits for an answer, so the page asks again until Ruru restarts.
///
/// Mirrored by `InstallState` in `src/app/updates.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum InstallState {
    #[default]
    Idle,
    Running,
    Failed {
        message: String,
    },
}

#[derive(Default)]
pub struct Install(Mutex<InstallState>);

impl Install {
    fn set(&self, state: InstallState) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = state;
    }

    fn get(&self) -> InstallState {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Marks an install as running, unless one already is.
    fn start(&self) -> bool {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        *state != InstallState::Running && {
            *state = InstallState::Running;
            true
        }
    }
}

fn json(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|err| err.to_string())
}

/// Carries out a request with the commands Ruru's own window uses.
pub async fn run(app: &AppHandle, request: Request) -> Result<Value, String> {
    let changes = request.changes_settings();
    let answer = answer(app, request).await?;
    if changes {
        let saved = settings::lock(&app.state::<SharedSettings>())
            .current()
            .for_page();
        if let Err(err) = app.emit(SETTINGS_EVENT, saved) {
            eprintln!("Ruru: changed settings could not reach the wall: {err}");
        }
    }
    Ok(answer)
}

async fn answer(app: &AppHandle, request: Request) -> Result<Value, String> {
    match request {
        Request::AppInfo => json(crate::app_info(app.clone())),
        Request::GetSettings => json(settings::get_settings(app.state())),
        Request::TestFrigate { url } => json(frigate::test_frigate(url).await?),
        Request::FrigateCameras { url } => json(frigate::frigate_cameras(url).await?),
        Request::SaveFrigateUrl { url } => {
            json(settings::save_frigate_url(app.state(), url).await?)
        }
        Request::TestMqtt { input, password } => {
            check_broker(app, &input, password.as_deref())?;
            json(mqtt::test_mqtt(app.state(), input, password).await?)
        }
        Request::SaveMqtt { input, password } => {
            check_broker(app, &input, password.as_deref())?;
            json(mqtt::save_mqtt(app.clone(), app.state(), input, password).await?)
        }
        Request::SaveWallOptions { options } => {
            json(settings::save_wall_options(app.state(), options).await?)
        }
        Request::SaveDynamicWall {
            options,
            server,
            dynamic,
        } => json(settings::save_dynamic_wall(app.state(), options, server, dynamic).await?),
        Request::ReplaceLayout {
            server,
            before,
            layout,
        } => replace_layout(app, server, before.as_ref(), layout),
        Request::SetFullScreen { full_screen } => {
            let window = app
                .get_webview_window("main")
                .ok_or("Ruru’s window is not open.")?;
            settings::set_full_screen(window, app.state(), full_screen).await?;
            // The window only tells the page about changes not yet saved.
            if let Err(err) = app.emit(settings::FULL_SCREEN_EVENT, full_screen) {
                eprintln!("Ruru: full screen could not reach the wall: {err}");
            }
            Ok(Value::Null)
        }
        Request::RuruStatus => json(status::read(app).await),
        Request::SetUpdateChannel { channel } => {
            json(settings::set_update_channel(app.state(), channel).await?)
        }
        Request::SetAutoUpdate { enabled } => {
            json(update::set_auto_update(app.state(), app.state(), enabled).await?)
        }
        Request::FakeUpdate => json(update::fake_update()),
        Request::CheckUpdate => json(update::check_update(app.clone()).await?),
        Request::InstallUpdate => {
            if app.state::<Install>().start() {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(message) = update::install_update(app.clone()).await {
                        app.state::<Install>().set(InstallState::Failed { message });
                    }
                });
            }
            Ok(Value::Null)
        }
        Request::InstallState => json(app.state::<Install>().get()),
        Request::SecurityIncidents => json(security::security_incidents().await?),
        Request::SecurityIncident { id } => json(security::security_incident(id).await?),
        Request::RespondToIncident { id, response } => {
            json(security::respond_to_incident(id, response).await?)
        }
        Request::DeleteSecurityReport { id } => json(security::delete_security_report(id).await?),
    }
}

/// Saves the layout a browser arranged and shows it on the wall. When the
/// wall's has changed since, it is left alone. Either way the browser gets
/// the settings as they are now.
///
/// Mirrored by `LayoutAnswer` in `src/app/api.ts`.
fn replace_layout(
    app: &AppHandle,
    server: String,
    before: Option<&SavedLayout>,
    layout: SavedLayout,
) -> Result<Value, String> {
    let state = app.state::<SharedSettings>();
    let (saved, settings) = {
        let mut store = settings::lock(&state);
        let saved = store
            .replace_layout(&server, before, layout.clone())
            .map_err(|err| err.to_string())?;
        (saved, store.current().for_page())
    };
    if saved && let Err(err) = app.emit(LAYOUT_EVENT, LayoutChange { server, layout }) {
        eprintln!("Ruru: the new layout could not reach the wall: {err}");
    }
    Ok(serde_json::json!({ "saved": saved, "settings": settings }))
}

/// Refuses to send the saved broker password somewhere new.
fn check_broker(app: &AppHandle, input: &MqttInput, password: Option<&str>) -> Result<(), String> {
    let state = app.state::<SharedSettings>();
    let store = settings::lock(&state);
    if mqtt::sends_password_elsewhere(input, password, &store.current().mqtt) {
        return Err(PASSWORD_AGAIN.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn requests_are_read_as_the_page_sends_them() {
        assert!(matches!(
            Request::parse("get_settings", json!({})),
            Some(Request::GetSettings)
        ));
        assert!(matches!(
            Request::parse("save_frigate_url", json!({ "url": "http://f" })),
            Some(Request::SaveFrigateUrl { url }) if url == "http://f"
        ));
        assert!(matches!(
            Request::parse(
                "respond_to_incident",
                json!({ "id": "1000-ab", "response": "dismissed" })
            ),
            Some(Request::RespondToIncident {
                response: Verdict::Dismissed,
                ..
            })
        ));
        let layout = json!({ "tiles": [{ "camera": "a", "x": 0, "y": 0, "w": 6, "h": 6 }], "hidden": ["b"] });
        assert!(matches!(
            Request::parse(
                "replace_layout",
                json!({ "server": "http://f", "before": null, "layout": layout })
            ),
            Some(Request::ReplaceLayout { before: None, layout, .. }) if layout.tiles.len() == 1
        ));
        assert!(matches!(
            Request::parse("set_full_screen", json!({ "fullScreen": true })),
            Some(Request::SetFullScreen { full_screen: true })
        ));
        assert!(matches!(
            Request::parse("ruru_status", json!({})),
            Some(Request::RuruStatus)
        ));
        let mqtt = json!({ "input": { "enabled": true, "host": "ha", "port": 1883, "tls": false, "username": "u", "discoveryPrefix": "homeassistant", "frigatePrefix": "frigate" }, "password": null });
        assert!(matches!(
            Request::parse("save_mqtt", mqtt),
            Some(Request::SaveMqtt { input, password: None }) if input.host == "ha"
        ));
    }

    #[test]
    fn what_belongs_on_this_computer_is_refused() {
        for name in [
            "enable_host_controls",
            "disable_host_controls",
            "set_host_reboot",
            "authorise_host_reboot",
            "save_security_agent",
            "export_security_report",
            "remote_access",
            "save_remote_access",
            "save_layout",
            "report_wall_state",
            "nonsense",
        ] {
            assert!(Request::parse(name, json!({})).is_none(), "{name}");
        }
    }

    #[test]
    fn missing_or_wrong_arguments_are_refused() {
        assert!(Request::parse("save_frigate_url", json!({})).is_none());
        assert!(Request::parse("set_auto_update", json!({ "enabled": "yes" })).is_none());
    }

    #[test]
    fn only_changes_reach_the_wall() {
        let reads = Request::parse("test_frigate", json!({ "url": "http://f" })).unwrap();
        assert!(!reads.changes_settings());
        let deletes = Request::parse("delete_security_report", json!({ "id": "1" })).unwrap();
        assert!(!deletes.changes_settings());
        let saves = Request::parse("set_auto_update", json!({ "enabled": true })).unwrap();
        assert!(saves.changes_settings());
    }

    #[test]
    fn one_install_runs_at_a_time_and_a_failed_one_can_be_tried_again() {
        let install = Install::default();
        assert_eq!(
            serde_json::to_value(install.get()).unwrap(),
            json!({ "state": "idle" })
        );
        assert!(install.start());
        assert!(!install.start());
        install.set(InstallState::Failed {
            message: "no".into(),
        });
        assert_eq!(
            serde_json::to_value(install.get()).unwrap(),
            json!({ "state": "failed", "message": "no" })
        );
        assert!(install.start());
    }
}
