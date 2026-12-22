//! The opt-in security agent: a service of its own, apart from the wall,
//! that sends a picture and updates while an incident is going on, with an
//! AI's view of it when the owner chose one, then a report. The wall only edits its settings. Ubuntu's `.deb` brings the service; elsewhere the
//! agent is not offered.

#[cfg(target_os = "linux")]
mod agent;
#[cfg(target_os = "linux")]
mod ai;
#[cfg(target_os = "linux")]
mod assess;
#[cfg(target_os = "linux")]
mod brief;
#[cfg(target_os = "linux")]
mod config;
#[cfg(target_os = "linux")]
mod frigate;
#[cfg(target_os = "linux")]
mod gotify;
#[cfg(target_os = "linux")]
mod incident;
#[cfg(target_os = "linux")]
mod incidents;
#[cfg(target_os = "linux")]
mod library;
#[cfg(target_os = "linux")]
mod links;
#[cfg(target_os = "linux")]
mod live;
#[cfg(target_os = "linux")]
mod mail;
#[cfg(target_os = "linux")]
mod partial;
#[cfg(target_os = "linux")]
mod past;
#[cfg(target_os = "linux")]
mod render;
#[cfg(target_os = "linux")]
mod report;
#[cfg(target_os = "linux")]
mod reporter;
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

/// Which AI assesses incidents.
///
/// Mirrored by `AiProvider` in `src/app/api.ts`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    #[default]
    None,
    Ollama,
    #[serde(rename = "openrouter")]
    OpenRouter,
    #[serde(rename = "openai")]
    OpenAi,
    ClaudeCode,
}

/// The AI as the page sends it.
///
/// Mirrored by `AiInput` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct AiInput {
    provider: Provider,
    model: String,
    /// Where Ollama is. The others have fixed addresses.
    url: String,
    /// `None` keeps the saved key.
    key: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Threat {
    None,
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Confidence {
    Low,
    Medium,
    High,
}

/// One answer from the AI, or why there is none.
///
/// Mirrored by `Assessment` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assessment {
    /// When it was made, in Unix seconds.
    pub at: u64,
    /// `None` for **Not assessed**, which never means safe.
    pub threat: Option<Threat>,
    pub confidence: Option<Confidence>,
    /// What happened in a few words, or empty when the AI gave none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub seen: String,
    /// The AI's reasons, or why it did not assess.
    pub why: String,
    /// The AI that answered, or empty when none was asked.
    pub model: String,
}

/// A saved incident **Try on a past incident** can use.
///
/// Mirrored by `PastIncident` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PastIncident {
    pub id: String,
    pub started: u64,
    pub title: String,
    /// The answer kept with it.
    pub saved: Option<Assessment>,
}

/// How the mail server is spoken to.
///
/// Mirrored by `MailSecurity` in `src/app/api.ts`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MailSecurity {
    #[default]
    Tls,
    Starttls,
    None,
}

/// The mail server as the page sends it.
///
/// Mirrored by `MailInput` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct MailInput {
    /// Empty for no email.
    host: String,
    port: u16,
    security: MailSecurity,
    username: String,
    /// `None` keeps the saved password.
    password: Option<String>,
    from: String,
    /// Addresses with commas between them.
    to: String,
}

/// The report settings as the page sends them.
///
/// Mirrored by `ReportInput` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct ReportInput {
    /// `None` for the AI that assesses incidents live.
    ai: Option<AiInput>,
    /// **Report instructions**.
    instructions: String,
    gotify: bool,
    home_assistant: bool,
    email: bool,
    mail: MailInput,
    keep_days: u16,
}

/// The report settings, without the AI's key and the mail password.
///
/// Mirrored by `ReportSettings` in `src/app/api.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSettings {
    /// Reports have an AI of their own, described below.
    own_ai: bool,
    ai_provider: Provider,
    ai_model: String,
    ai_url: String,
    ai_key_saved: bool,
    instructions: String,
    default_instructions: String,
    gotify: bool,
    home_assistant: bool,
    email: bool,
    mail_host: String,
    mail_port: u16,
    mail_security: MailSecurity,
    mail_username: String,
    mail_password_saved: bool,
    mail_from: String,
    mail_to: String,
    keep_days: u16,
    /// What **Analyse recent events** offers, and what Home Assistant chose.
    targets: Vec<String>,
    target: String,
    minutes: u8,
}

/// A report in the list.
///
/// Mirrored by `ReportItem` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReportItem {
    pub id: String,
    pub title: String,
    pub created: u64,
    /// It is done, assessed or not.
    pub finished: bool,
    /// `None` for **Not assessed**.
    pub threat: Option<Threat>,
}

/// What the owner answered to an incident.
///
/// Mirrored by `Verdict` in `src/app/api.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Confirmed,
    Dismissed,
}

/// One step of the agent's work on an incident.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    /// Getting pictures from Frigate.
    Pictures,
    /// The AI is assessing it live.
    Looking,
    /// Asking Frigate what happened, for the report.
    Events,
    /// The AI is writing the report.
    Writing,
}

/// What the agent is doing about an incident now.
///
/// Mirrored by `Doing` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Doing {
    pub what: What,
    /// When it began.
    pub since: u64,
    /// How many pictures the AI is looking at.
    pub pictures: usize,
}

/// An incident in the browser's list, or a report on recent events.
///
/// Mirrored by `IncidentItem` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentItem {
    pub id: String,
    pub title: String,
    pub started: u64,
    /// `None` while it is open.
    pub ended: Option<u64>,
    /// It is a report asked for with **Analyse recent events**.
    pub recent: bool,
    pub cameras: Vec<String>,
    /// `None` for **Not assessed**.
    pub threat: Option<Threat>,
    /// The token of the picture that shows it best.
    pub picture: Option<String>,
    pub summary: String,
    /// The owner's last answer.
    pub response: Option<Verdict>,
    /// `None` when nothing is under way.
    pub doing: Option<Doing>,
}

/// Mirrored by `IncidentPicture` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentPicture {
    pub token: String,
    pub camera: String,
    pub at: u64,
}

/// Something Frigate saw, or a request. Its place in the list numbers its
/// clip.
///
/// Mirrored by `IncidentEvent` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentEvent {
    pub at: u64,
    pub until: Option<u64>,
    /// Empty for a request, which has no clip.
    pub camera: String,
    pub what: String,
}

/// Mirrored by `IncidentAssessment` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentAssessment {
    #[serde(flatten)]
    pub result: Assessment,
    /// The tokens of the pictures the AI was shown.
    pub pictures: Vec<String>,
}

/// Mirrored by `IncidentResponse` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentResponse {
    pub response: Verdict,
    pub at: u64,
}

/// What a statement rests on: a picture's token or an event's place.
///
/// Mirrored by `Cite` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Cite {
    Picture(String),
    Event(usize),
}

/// Mirrored by `Statement` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Statement {
    pub text: String,
    pub cites: Vec<Cite>,
}

/// Mirrored by `IncidentReport` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentReport {
    /// It is done, assessed or not.
    pub finished: bool,
    /// `None` for **Not assessed**.
    pub threat: Option<Threat>,
    pub confidence: Option<Confidence>,
    pub summary: Vec<Statement>,
    pub observations: Vec<Statement>,
    pub conclusions: Vec<Statement>,
    pub uncertainties: Vec<String>,
    /// Why it was not assessed.
    pub why: String,
    pub model: String,
}

/// One incident in depth.
///
/// Mirrored by `IncidentDetail` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentDetail {
    #[serde(flatten)]
    pub item: IncidentItem,
    /// Oldest first.
    pub pictures: Vec<IncidentPicture>,
    pub events: Vec<IncidentEvent>,
    pub assessments: Vec<IncidentAssessment>,
    pub responses: Vec<IncidentResponse>,
    /// `None` while the incident is open.
    pub report: Option<IncidentReport>,
}

/// The time and camera of an event, to ask Frigate for its clip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recording {
    pub camera: String,
    pub from: u64,
    pub to: u64,
    /// The event only just began, so Frigate may have yet to save it.
    pub fresh: bool,
}

/// The agent's settings and how it is doing. The Gotify token and the AI's key
/// stay in Rust.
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
    ai_provider: Provider,
    ai_model: String,
    ai_url: String,
    ai_key_saved: bool,
    instructions: String,
    default_instructions: String,
    normal: String,
    default_normal: String,
    /// How often the AI was asked in the last hour, and the most it may be.
    assessments: usize,
    assessment_limit: usize,
    report: ReportSettings,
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
    ai: AiInput,
    /// **Live assessment instructions**.
    instructions: String,
    /// **What is normal at home**.
    normal: String,
    report: ReportInput,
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

/// How the agent is doing, for the browser's Home page.
///
/// Mirrored by `AgentHealth` in `src/app/api.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHealth {
    enabled: bool,
    running: bool,
    connected: bool,
    /// Frigate's reviews open incidents.
    analysis: bool,
    /// What is wrong.
    message: Option<String>,
}

/// How the agent is doing, or `None` where it is not available.
pub async fn health() -> Option<AgentHealth> {
    match security_agent().await {
        Ok(agent) => agent.supported.then_some(AgentHealth {
            enabled: agent.enabled,
            running: agent.running,
            connected: agent.connected,
            analysis: agent.analysis,
            message: agent.message,
        }),
        Err(message) => supported().then_some(AgentHealth {
            enabled: true,
            message: Some(message),
            ..AgentHealth::default()
        }),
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

/// Sends a drawn picture to the AI, from a unit with the service's limits. A
/// missing key uses the saved one: the reports' own with `reports`.
#[tauri::command]
pub async fn test_security_ai(ai: AiInput, reports: bool) -> Result<Assessment, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::test_ai(&files, ai, reports)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (ai, reports);
        Err(UNSUPPORTED.into())
    }
}

/// The newest ended incidents with pictures, for **Try on a past incident**.
#[tauri::command]
pub async fn security_past_incidents() -> Result<Vec<PastIncident>, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(|files| past::list(&files)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(Vec::new())
    }
}

/// Asks the AI about a saved incident again with the instructions on the
/// page, from a unit with the service's limits. It sends no messages and saves
/// nothing.
#[tauri::command]
pub async fn try_security_incident(
    id: String,
    ai: AiInput,
    instructions: String,
    normal: String,
) -> Result<Assessment, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::try_past(&files, id, ai, &instructions, &normal)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, ai, instructions, normal);
        Err(UNSUPPORTED.into())
    }
}

/// Every saved report, newest first.
#[tauri::command]
pub async fn security_reports() -> Result<Vec<ReportItem>, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(|files| library::list(&files)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(Vec::new())
    }
}

/// One report as an HTML page that needs nothing else.
#[tauri::command]
pub async fn security_report(id: String) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| library::open(&files, &id, None)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

/// Saves a report as an HTML file in the Downloads folder, giving back where.
#[tauri::command]
pub async fn export_security_report(app: tauri::AppHandle, id: String) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        let folder = app
            .path()
            .download_dir()
            .or_else(|_| app.path().home_dir())
            .map_err(|err| err.to_string())?;
        blocking(move |files| library::export(&files, &id, &folder)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, id);
        Err(UNSUPPORTED.into())
    }
}

/// Deletes a report with its incident and pictures.
#[tauri::command]
pub async fn delete_security_report(id: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| library::delete(&files, &id)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

/// Asks the service for a report on the last `minutes` of the chosen cameras.
#[tauri::command]
pub async fn analyse_recent_events(target: String, minutes: u8) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::analyse_recent(&files, target, minutes)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (target, minutes);
        Err(UNSUPPORTED.into())
    }
}

/// Sends a test email, from a unit with the service's limits. A missing
/// password uses the saved one.
#[tauri::command]
pub async fn test_security_mail(mail: MailInput) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::test_mail(&files, mail)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = mail;
        Err(UNSUPPORTED.into())
    }
}

/// Writes a saved report again with the instructions on the page, from a unit
/// with the service's limits, and gives it back as HTML. It sends and saves
/// nothing.
#[tauri::command]
pub async fn try_security_report(
    id: String,
    ai: AiInput,
    report_ai: Option<AiInput>,
    instructions: String,
    normal: String,
) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::try_report(&files, id, ai, report_ai, &instructions, &normal))
            .await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, ai, report_ai, instructions, normal);
        Err(UNSUPPORTED.into())
    }
}

/// Whether the server at `url` is this computer, so Settings can warn that its
/// work competes with the wall.
#[tauri::command]
pub async fn security_on_this_computer(url: String) -> bool {
    #[cfg(target_os = "linux")]
    {
        tauri::async_runtime::spawn_blocking(move || ai::on_this_computer(&url))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = url;
        false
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

/// Tells the agent the address a browser opens Ruru at, so its messages can
/// link there. A failure is logged; remote access works without it.
pub async fn follow_remote(remote: crate::settings::RemoteSettings) {
    #[cfg(target_os = "linux")]
    if let Err(err) = blocking(move |files| setup::follow_remote(&files, &remote)).await {
        eprintln!("Ruru: the security agent keeps its old remote address: {err}");
    }
    #[cfg(not(target_os = "linux"))]
    let _ = remote;
}

/// Every saved incident, newest first, for a browser.
pub async fn security_incidents() -> Result<Vec<IncidentItem>, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::list(&files)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(Vec::new())
    }
}

/// A number that is another one after the incidents changed, so a browser can
/// be told at once.
pub async fn incidents_changed() -> u64 {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| Ok(live::stamp(&files)))
            .await
            .unwrap_or_default()
    }
    #[cfg(not(target_os = "linux"))]
    {
        0
    }
}

/// One incident in depth, for a browser.
pub async fn security_incident(id: String) -> Result<IncidentDetail, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::open(&files, &id)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

/// Saves the owner's answer to an incident, giving the incident back.
pub async fn respond_to_incident(id: String, response: Verdict) -> Result<IncidentDetail, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::respond(&files, &id, response)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, response);
        Err(UNSUPPORTED.into())
    }
}

/// One of an incident's pictures, as JPEG.
pub async fn incident_picture(id: String, token: String) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::picture(&files, &id, &token)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, token);
        Err(UNSUPPORTED.into())
    }
}

/// An incident's report as a file: its name and HTML.
pub async fn incident_export(id: String) -> Result<(String, String), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::export(&files, &id)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

/// What to ask Frigate for to play the event that began on `camera` at `at`.
pub async fn incident_recording(id: String, camera: String, at: u64) -> Result<Recording, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::recording(&files, &id, &camera, at)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, camera, at);
        Err(UNSUPPORTED.into())
    }
}
