use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::{
    RemoteAccessInput, RemoteState, people,
    server::{Scope, Visitor},
    status,
};
use crate::{
    frigate,
    host_controls::{self, HostControlsCredentials},
    mqtt::{self, MqttInput},
    people::{GotifyInput, PersonInput},
    security::{self, AiInput, HomeInput, MailInput, SecurityInput, Verdict},
    settings::{self, DynamicWall, SavedLayout, SharedSettings, UpdateChannel, WallOptions},
    update,
};

pub const SETTINGS_EVENT: &str = "settings-changed";
pub const LAYOUT_EVENT: &str = "layout-changed";

const PASSWORD_AGAIN: &str =
    "Enter the MQTT password again. It is needed when you change the broker, port or TLS remotely.";

#[derive(Clone, Serialize)]
struct LayoutChange {
    server: String,
    layout: SavedLayout,
}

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
    IncidentCost {
        id: String,
    },
    RespondToIncident {
        id: String,
        response: Verdict,
    },
    MakeIncidentVideo {
        id: String,
    },
    EditIncidentVideo {
        id: String,
    },
    SecurityAgent,
    SaveSecurityAgent {
        input: Box<SecurityInput>,
    },
    TestSecurityAi {
        ai: AiInput,
        reports: bool,
    },
    TestSecurityMail {
        mail: MailInput,
    },
    TestSecurityHome {
        home: HomeInput,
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
        reviewer: Option<String>,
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
    People,
    SavePerson {
        input: PersonInput,
    },
    RemovePerson {
        id: String,
    },
    TestPersonGotify {
        id: Option<String>,
        gotify: GotifyInput,
    },
    AddDevice {
        person: String,
    },
    SignOutDevice {
        id: String,
    },
    RemoteAccess,
    SaveRemoteAccess {
        input: RemoteAccessInput,
    },
}

impl Request {
    pub fn parse(name: &str, args: Value) -> Option<Self> {
        let mut request = serde_json::json!({ "name": name });
        if args.as_object().is_some_and(|args| !args.is_empty()) {
            request["args"] = args;
        }
        serde_json::from_value(request).ok()
    }

    pub fn allowed(&self, scope: &Scope) -> bool {
        match scope {
            Scope::Admin => true,
            Scope::Incidents => matches!(
                self,
                Self::SecurityIncidents
                    | Self::SecurityIncident { .. }
                    | Self::RespondToIncident { .. }
            ),
            Scope::Incident(only) => match self {
                Self::SecurityIncident { id } | Self::RespondToIncident { id, .. } => id == only,
                _ => false,
            },
        }
    }

    pub fn needs_password(&self) -> bool {
        matches!(
            self,
            Self::ApproveHostReboot { .. }
                | Self::SavePerson { .. }
                | Self::RemovePerson { .. }
                | Self::AddDevice { .. }
                | Self::SaveRemoteAccess { .. }
        )
    }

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

pub async fn run(app: &AppHandle, request: Request, visitor: &Visitor) -> Result<Value, String> {
    let changes = request.changes_settings();
    let answer = answer(app, request, visitor).await?;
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

async fn answer(app: &AppHandle, request: Request, visitor: &Visitor) -> Result<Value, String> {
    match request {
        Request::AppInfo => json(crate::app_info(app.clone())),
        Request::GetSettings => json(settings::get_settings(app.state())?),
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
        Request::IncidentCost { id } => json(security::incident_cost(id).await?),
        Request::RespondToIncident { id, response } => {
            let by = Some(visitor.name.clone());
            json(security::respond_to_incident(id, response, by).await?)
        }
        Request::MakeIncidentVideo { id } => json(security::make_incident_video(id).await?),
        Request::EditIncidentVideo { id } => json(security::edit_incident_video(id).await?),
        Request::SecurityAgent => json(security::security_agent().await?),
        Request::SaveSecurityAgent { input } => {
            let remote = app.state::<RemoteState>();
            json(security::save_security_agent(app.state(), remote, *input).await?)
        }
        Request::TestSecurityAi { ai, reports } => {
            json(security::test_security_ai(ai, reports).await?)
        }
        Request::TestSecurityMail { mail } => json(security::test_security_mail(mail).await?),
        Request::TestSecurityHome { home } => json(security::test_security_home(home).await?),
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
            reviewer,
            instructions,
            normal,
        } => json(
            security::try_security_report(id, ai, report_ai, reviewer, instructions, normal)
                .await?,
        ),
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
        Request::People => json(people::view(app, visitor.device.as_deref()).await),
        Request::SavePerson { input } => {
            people::save(app, input)?;
            json(people::view(app, visitor.device.as_deref()).await)
        }
        Request::RemovePerson { id } => {
            people::remove(app, &id).await?;
            json(people::view(app, visitor.device.as_deref()).await)
        }
        Request::TestPersonGotify { id, gotify } => {
            json(people::test_person_gotify(app.state(), id, gotify).await?)
        }
        Request::AddDevice { person } => json(people::add(app, &person).await?),
        Request::SignOutDevice { id } => {
            people::sign_out(app, &id).await?;
            json(people::view(app, visitor.device.as_deref()).await)
        }
        Request::RemoteAccess => json(super::remote_access(app.clone(), app.state()).await?),
        Request::SaveRemoteAccess { input } => json(super::save_from_browser(app, input).await?),
    }
}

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
            "authorise_host_reboot",
            "export_security_report",
            "save_layout",
            "report_wall_state",
            "nonsense",
        ] {
            assert!(Request::parse(name, json!({})).is_none(), "{name}");
        }
    }

    fn every_command() -> Vec<(&'static str, Value)> {
        let account = json!({ "shared": true, "username": "", "password": "" });
        let remote = json!({ "enabled": true, "address": "https://r", "port": 8791, "proxy": "127.0.0.1", "password": null });
        let mqtt = json!({ "enabled": true, "host": "ha", "port": 1883, "tls": false, "username": "u", "discoveryPrefix": "homeassistant", "frigatePrefix": "frigate" });
        let ai = json!({ "provider": "none", "model": "", "url": "", "key": null });
        let mail = json!({ "host": "", "port": 0, "security": "tls", "username": "", "password": null, "from": "", "to": "" });
        let report = json!({ "ai": null, "instructions": "", "gotify": true, "homeAssistant": true, "email": false, "mail": mail, "keepDays": 30 });
        let home = json!({ "url": "", "token": null, "entities": [], "alarm": "", "cameras": [] });
        let agent = json!({ "enabled": true, "analysis": null, "cameras": [], "alerts": true, "detections": false, "linkAddress": "", "ai": ai, "instructions": "", "normal": "", "report": report, "home": home });
        let options = serde_json::to_value(WallOptions::default()).unwrap();
        let dynamic = serde_json::to_value(DynamicWall::default()).unwrap();
        let layout = json!({ "tiles": [], "hidden": [] });
        let gotify = json!({ "url": "https://gotify.local", "token": null });
        let person = json!({ "id": null, "name": "Sam", "access": "incidents", "gotify": gotify });
        vec![
            ("app_info", json!({})),
            ("get_settings", json!({})),
            ("test_frigate", json!({ "url": "http://f" })),
            ("frigate_cameras", json!({ "url": "http://f" })),
            ("save_frigate_url", json!({ "url": "http://f" })),
            ("test_mqtt", json!({ "input": mqtt, "password": null })),
            ("save_mqtt", json!({ "input": mqtt, "password": null })),
            ("save_wall_options", json!({ "options": options })),
            (
                "save_dynamic_wall",
                json!({ "options": options, "server": null, "dynamic": dynamic }),
            ),
            (
                "replace_layout",
                json!({ "server": "http://f", "before": null, "layout": layout }),
            ),
            ("set_full_screen", json!({ "fullScreen": true })),
            ("ruru_status", json!({})),
            ("set_update_channel", json!({ "channel": "edge" })),
            ("set_auto_update", json!({ "enabled": true })),
            ("fake_update", json!({})),
            ("check_update", json!({})),
            ("install_update", json!({})),
            ("install_state", json!({})),
            ("security_incidents", json!({})),
            ("security_incident", json!({ "id": "1000-ab" })),
            ("incident_cost", json!({ "id": "1000-ab" })),
            (
                "respond_to_incident",
                json!({ "id": "1000-ab", "response": "confirmed" }),
            ),
            ("make_incident_video", json!({ "id": "1000-ab" })),
            ("edit_incident_video", json!({ "id": "1000-ab" })),
            ("security_agent", json!({})),
            ("save_security_agent", json!({ "input": agent })),
            ("test_security_ai", json!({ "ai": ai, "reports": false })),
            ("test_security_mail", json!({ "mail": mail })),
            ("test_security_home", json!({ "home": home })),
            ("security_past_incidents", json!({})),
            (
                "try_security_incident",
                json!({ "id": "1", "ai": ai, "instructions": "", "normal": "" }),
            ),
            ("security_on_this_computer", json!({ "url": "http://o" })),
            ("security_reports", json!({})),
            ("security_report", json!({ "id": "1000-ab" })),
            ("delete_security_report", json!({ "id": "1000-ab" })),
            (
                "analyse_recent_events",
                json!({ "target": "All cameras", "minutes": 5 }),
            ),
            (
                "try_security_report",
                json!({ "id": "1", "ai": ai, "reportAi": null, "reviewer": "", "instructions": "", "normal": "" }),
            ),
            ("host_controls_status", json!({})),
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
            ("people", json!({})),
            ("save_person", json!({ "input": person })),
            ("remove_person", json!({ "id": "sam" })),
            (
                "test_person_gotify",
                json!({ "id": null, "gotify": gotify }),
            ),
            ("add_device", json!({ "person": "sam" })),
            ("sign_out_device", json!({ "id": "1" })),
            ("remote_access", json!({})),
            ("save_remote_access", json!({ "input": remote })),
        ]
    }

    fn commands(pick: impl Fn(&Request) -> bool) -> Vec<&'static str> {
        let every = every_command().into_iter();
        every
            .filter(|(name, args)| {
                pick(&Request::parse(name, args.clone()).unwrap_or_else(|| panic!("{name}")))
            })
            .map(|(name, _)| name)
            .collect()
    }

    #[test]
    fn every_command_a_browser_may_send_is_tested() {
        let unknown = serde_json::from_value::<Request>(json!({ "name": "nonsense" }));
        let known = unknown.err().unwrap().to_string();
        let known: Vec<_> = known.split('`').skip(3).step_by(2).collect();
        assert_eq!(known, commands(|_| true));
    }

    #[test]
    fn each_access_has_its_own_commands() {
        assert_eq!(
            commands(|request| request.allowed(&Scope::Admin)).len(),
            every_command().len()
        );
        assert_eq!(
            commands(|request| request.allowed(&Scope::Incidents)),
            [
                "security_incidents",
                "security_incident",
                "respond_to_incident"
            ]
        );
        let link = |id: &str| Scope::Incident(id.into());
        assert_eq!(
            commands(|request| request.allowed(&link("1000-ab"))),
            ["security_incident", "respond_to_incident"]
        );
        assert!(commands(|request| request.allowed(&link("2000-ab"))).is_empty());
    }

    #[test]
    fn only_these_need_the_password_again() {
        assert_eq!(
            commands(Request::needs_password),
            [
                "approve_host_reboot",
                "save_person",
                "remove_person",
                "add_device",
                "save_remote_access"
            ]
        );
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
