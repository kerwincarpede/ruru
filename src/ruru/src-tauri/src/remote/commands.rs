//! What a browser may ask for, and nothing else. Host controls, reboot
//! approval and remote access itself need the remote access password again.

use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::{RemoteAccessInput, status};
use crate::{
    frigate,
    host_controls::{self, HostControlsCredentials},
    mqtt::{self, MqttInput},
    security::{self, AiInput, MailInput, SecurityInput, Verdict},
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
#[serde(
    tag = "name",
    content = "args",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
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
    SecurityAgent,
    SaveSecurityAgent {
        // Much larger than the other requests.
        input: Box<SecurityInput>,
    },
    TestSecurityGotify {
        url: String,
        token: Option<String>,
    },
    TestSecurityAi {
        ai: AiInput,
        reports: bool,
    },
    TestSecurityMail {
        mail: MailInput,
    },
    SecurityPastIncidents,
    TrySecurityIncident {
        id: String,
        ai: AiInput,
        instructions: String,
        normal: String,
    },
    SecurityOnThisComputer {
        url: String,
    },
    SecurityReports,
    SecurityReport {
        id: String,
    },
    DeleteSecurityReport {
        id: String,
    },
    AnalyseRecentEvents {
        target: String,
        minutes: u8,
    },
    TrySecurityReport {
        id: String,
        ai: AiInput,
        report_ai: Option<AiInput>,
        instructions: String,
        normal: String,
    },
    HostControlsStatus,
    TestHostControls {
        credentials: HostControlsCredentials,
    },
    EnableHostControls {
        credentials: HostControlsCredentials,
        consent: bool,
    },
    DisableHostControls,
    SetHostReboot {
        enabled: bool,
    },
    ApproveHostReboot {
        administrator_password: String,
    },
    RemoteAccess,
    SaveRemoteAccess {
        input: RemoteAccessInput,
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

    /// The remote access password has to come with it again, so a browser
    /// left signed in is not enough.
    pub fn needs_password(&self) -> bool {
        matches!(
            self,
            Self::TestHostControls { .. }
                | Self::EnableHostControls { .. }
                | Self::DisableHostControls
                | Self::SetHostReboot { .. }
                | Self::ApproveHostReboot { .. }
                | Self::SaveRemoteAccess { .. }
        )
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
        Request::SecurityAgent => json(security::security_agent().await?),
        // These refuse to send a saved token, password or key to an address
        // it was not saved for.
        Request::SaveSecurityAgent { input } => {
            json(security::save_security_agent(app.state(), *input).await?)
        }
        Request::TestSecurityGotify { url, token } => {
            json(security::test_security_gotify(url, token).await?)
        }
        Request::TestSecurityAi { ai, reports } => {
            json(security::test_security_ai(ai, reports).await?)
        }
        Request::TestSecurityMail { mail } => json(security::test_security_mail(mail).await?),
        Request::SecurityPastIncidents => json(security::security_past_incidents().await?),
        Request::TrySecurityIncident {
            id,
            ai,
            instructions,
            normal,
        } => json(security::try_security_incident(id, ai, instructions, normal).await?),
        Request::SecurityOnThisComputer { url } => {
            json(security::security_on_this_computer(url).await)
        }
        Request::SecurityReports => json(security::security_reports().await?),
        Request::SecurityReport { id } => json(security::security_report(id).await?),
        Request::DeleteSecurityReport { id } => json(security::delete_security_report(id).await?),
        Request::AnalyseRecentEvents { target, minutes } => {
            json(security::analyse_recent_events(target, minutes).await?)
        }
        Request::TrySecurityReport {
            id,
            ai,
            report_ai,
            instructions,
            normal,
        } => json(security::try_security_report(id, ai, report_ai, instructions, normal).await?),
        Request::HostControlsStatus => json(host_controls::host_controls_status().await?),
        Request::TestHostControls { credentials } => {
            json(host_controls::test_host_controls(app.state(), credentials).await?)
        }
        Request::EnableHostControls {
            credentials,
            consent,
        } => json(host_controls::enable_from_browser(app.clone(), credentials, consent).await?),
        Request::DisableHostControls => {
            json(host_controls::disable_host_controls(app.clone()).await?)
        }
        Request::SetHostReboot { enabled } => json(host_controls::set_host_reboot(enabled).await?),
        Request::ApproveHostReboot {
            administrator_password,
        } => json(host_controls::approve_host_reboot(administrator_password).await?),
        Request::RemoteAccess => json(super::remote_access(app.clone(), app.state()).await?),
        Request::SaveRemoteAccess { input } => json(super::save_from_browser(app, input).await?),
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
            // Its prompt and its file would be on that computer.
            "authorise_host_reboot",
            "export_security_report",
            "save_layout",
            "report_wall_state",
            "nonsense",
        ] {
            assert!(Request::parse(name, json!({})).is_none(), "{name}");
        }
    }

    #[test]
    fn host_controls_reboot_and_remote_access_need_the_password_again() {
        let account = json!({ "shared": true, "username": "", "password": "" });
        let remote = json!({ "enabled": true, "address": "https://r", "port": 8791, "proxy": "127.0.0.1", "password": null });
        for (name, args) in [
            ("test_host_controls", json!({ "credentials": account })),
            (
                "enable_host_controls",
                json!({ "credentials": account, "consent": true }),
            ),
            ("disable_host_controls", json!({})),
            ("set_host_reboot", json!({ "enabled": true })),
            (
                "approve_host_reboot",
                json!({ "administratorPassword": "p" }),
            ),
            ("save_remote_access", json!({ "input": remote })),
        ] {
            let request = Request::parse(name, args).expect(name);
            assert!(request.needs_password(), "{name}");
        }
        for name in ["host_controls_status", "remote_access", "security_agent"] {
            let request = Request::parse(name, json!({})).expect(name);
            assert!(!request.needs_password(), "{name}");
        }
        let layout = json!({ "tiles": [], "hidden": [] });
        for (name, args) in [
            (
                "replace_layout",
                json!({ "server": "http://f", "before": null, "layout": layout }),
            ),
            ("set_full_screen", json!({ "fullScreen": true })),
            ("security_incident", json!({ "id": "1000-ab" })),
        ] {
            let request = Request::parse(name, args).expect(name);
            assert!(!request.needs_password(), "{name}");
        }
    }

    #[test]
    fn the_security_agent_s_arguments_are_read_as_the_page_sends_them() {
        let ai = json!({ "provider": "openai", "model": "m", "url": "", "key": null });
        let args = json!({ "id": "1", "ai": ai, "reportAi": ai, "instructions": "", "normal": "" });
        assert!(matches!(
            Request::parse("try_security_report", args),
            Some(Request::TrySecurityReport {
                report_ai: Some(_),
                ..
            })
        ));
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
