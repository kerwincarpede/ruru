#[cfg(target_os = "linux")]
mod agent;
#[cfg(target_os = "linux")]
mod ai;
#[cfg(target_os = "linux")]
mod assess;
#[cfg(target_os = "linux")]
mod brief;
#[cfg(target_os = "linux")]
mod checks;
#[cfg(target_os = "linux")]
mod config;
#[cfg(target_os = "linux")]
mod diagram;
#[cfg(target_os = "linux")]
mod down;
#[cfg(target_os = "linux")]
mod edit;
#[cfg(target_os = "linux")]
mod film;
#[cfg(target_os = "linux")]
mod footage;
#[cfg(target_os = "linux")]
mod frigate;
#[cfg(target_os = "linux")]
mod gotify;
#[cfg(target_os = "linux")]
mod home;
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
mod map;
#[cfg(target_os = "linux")]
mod package;
#[cfg(target_os = "linux")]
mod partial;
#[cfg(target_os = "linux")]
mod past;
#[cfg(target_os = "linux")]
mod post;
#[cfg(target_os = "linux")]
mod render;
#[cfg(target_os = "linux")]
mod report;
#[cfg(target_os = "linux")]
mod reporter;
#[cfg(target_os = "linux")]
mod review;
#[cfg(target_os = "linux")]
mod setup;
#[cfg(target_os = "linux")]
mod shrink;
#[cfg(target_os = "linux")]
mod spent;
#[cfg(target_os = "linux")]
mod spoken;
#[cfg(target_os = "linux")]
mod store;
#[cfg(all(test, target_os = "linux"))]
mod testing;
#[cfg(target_os = "linux")]
mod wire;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::{people::Gotify, remote::RemoteState, settings::SharedSettings};

#[cfg(not(target_os = "linux"))]
const UNSUPPORTED: &str = "The security agent needs Ruru’s Ubuntu .deb.";

#[cfg(target_os = "linux")]
pub fn dispatch() -> Option<Result<(), String>> {
    match std::env::args().nth(1).as_deref() {
        Some("--security-agent") => Some(config::Files::locate().and_then(agent::run)),
        Some("--security-agent-test") => Some(setup::run_test()),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[cfg(target_os = "linux")]
fn micros() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_micros() as u64
}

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

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct AiInput {
    provider: Provider,
    model: String,
    url: String,
    key: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Seen {
    Yes,
    No,
    Unclear,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    OnProperty,
    Entering,
    AtGate,
    Outside,
    Unclear,
    Nowhere,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sighting {
    pub person: Seen,
    pub person_where: Place,
    pub vehicle: Seen,
    pub vehicle_where: Place,
    pub vehicle_moving: Seen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HomeEntity {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct HomeInput {
    url: String,
    token: Option<String>,
    entities: Vec<String>,
    alarm: String,
    cameras: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeSettings {
    url: String,
    token_saved: bool,
    entities: Vec<String>,
    alarm: String,
    cameras: Vec<String>,
    checks: usize,
    check_limit: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assessment {
    pub at: u64,
    pub threat: Option<Threat>,
    pub confidence: Option<Confidence>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub seen: String,
    pub why: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sighting: Option<Sighting>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PastIncident {
    pub id: String,
    pub started: u64,
    pub title: String,
    pub saved: Option<Assessment>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MailSecurity {
    #[default]
    Tls,
    Starttls,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct MailInput {
    host: String,
    port: u16,
    security: MailSecurity,
    username: String,
    password: Option<String>,
    from: String,
    to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct ReportInput {
    ai: Option<AiInput>,
    instructions: String,
    gotify: bool,
    home_assistant: bool,
    email: bool,
    mail: MailInput,
    keep_days: u16,
    reviewer: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSettings {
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
    reviewer: String,
    default_reviewer: String,
    targets: Vec<String>,
    target: String,
    minutes: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReportItem {
    pub id: String,
    pub title: String,
    pub created: u64,
    pub finished: bool,
    pub threat: Option<Threat>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Confirmed,
    Dismissed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Pictures,
    Looking,
    Events,
    Writing,
    Checking,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Doing {
    pub what: What,
    pub since: u64,
    pub pictures: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StartedKind {
    Alarm,
    Camera,
    Request,
    Recent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlarmSensor {
    pub name: String,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StartedBy {
    pub kind: StartedKind,
    pub camera: Option<String>,
    pub mode: Option<&'static str>,
    pub sensors: Option<Vec<AlarmSensor>>,
    pub what: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentAlarm {
    pub at: u64,
    pub mode: Option<&'static str>,
    pub sensors: Option<Vec<AlarmSensor>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentMoment {
    pub camera: String,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentItem {
    pub id: String,
    pub title: String,
    pub started: u64,
    pub ended: Option<u64>,
    pub recent: bool,
    pub cameras: Vec<String>,
    pub threat: Option<Threat>,
    pub picture: Option<String>,
    pub summary: String,
    pub response: Option<Verdict>,
    pub doing: Option<Doing>,
    #[serde(rename = "startedBy")]
    pub started_by: StartedBy,
    pub alarms: Vec<IncidentAlarm>,
    pub moments: Vec<IncidentMoment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentPicture {
    pub token: String,
    pub camera: String,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentEvent {
    pub at: u64,
    pub until: Option<u64>,
    pub camera: String,
    pub what: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentAssessment {
    #[serde(flatten)]
    pub result: Assessment,
    pub pictures: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentResponse {
    pub response: Verdict,
    pub at: u64,
    pub by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Cite {
    Picture(String),
    Event(usize),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Statement {
    pub text: String,
    pub cites: Vec<Cite>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaceKind {
    Outside,
    Gate,
    Open,
    Building,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiagramPlace {
    pub name: String,
    pub kind: PlaceKind,
    pub column: u8,
    pub row: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiagramActor {
    pub name: String,
    pub picture: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiagramStep {
    pub at: u64,
    pub actor: Option<usize>,
    pub place: usize,
    pub text: String,
    pub seen: bool,
    pub cites: Vec<Cite>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentDiagram {
    pub places: Vec<DiagramPlace>,
    pub actors: Vec<DiagramActor>,
    pub steps: Vec<DiagramStep>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentReport {
    pub finished: bool,
    pub threat: Option<Threat>,
    pub confidence: Option<Confidence>,
    pub summary: Vec<Statement>,
    pub observations: Vec<Statement>,
    pub conclusions: Vec<Statement>,
    pub uncertainties: Vec<String>,
    pub why: String,
    pub model: String,
    pub reviewer: String,
    pub corrected: String,
    pub diagram: Option<IncidentDiagram>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncidentDetail {
    #[serde(flatten)]
    pub item: IncidentItem,
    pub pictures: Vec<IncidentPicture>,
    pub events: Vec<IncidentEvent>,
    pub assessments: Vec<IncidentAssessment>,
    pub responses: Vec<IncidentResponse>,
    pub report: Option<IncidentReport>,
    pub footage: Option<Footage>,
    pub video: Option<Video>,
    pub edit: Option<AiCut>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiCut {
    pub at: u64,
    pub model: String,
    pub scenes: Vec<Scene>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scene {
    pub cameras: Vec<String>,
    pub from: u64,
    pub to: u64,
    pub why: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Video {
    Making,
    Partial,
    Gone,
    Failed,
    Kept,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Footage {
    pub number: u32,
    pub length: u64,
    pub pieces: Vec<FootagePiece>,
    pub triggers: Vec<u64>,
    pub more: bool,
    pub cut: bool,
    #[serde(default)]
    pub missing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FootagePiece {
    pub camera: String,
    pub from: u64,
    pub to: u64,
    pub at: u64,
    pub tracked: Option<Vec<(u64, u64)>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncidentCost {
    pub recorded: bool,
    pub cost: Option<f64>,
    pub tokens: u64,
    pub at_least: bool,
    pub questions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recording {
    pub camera: String,
    pub from: u64,
    pub to: u64,
    pub fresh: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityAgent {
    supported: bool,
    enabled: bool,
    running: bool,
    connected: bool,
    message: Option<String>,
    analysis: bool,
    cameras: Vec<String>,
    gone: Vec<String>,
    alerts: bool,
    detections: bool,
    before: u8,
    link_address: String,
    ai_provider: Provider,
    ai_model: String,
    ai_url: String,
    ai_key_saved: bool,
    instructions: String,
    default_instructions: String,
    normal: String,
    default_normal: String,
    assessments: usize,
    assessment_limit: usize,
    report: ReportSettings,
    home: HomeSettings,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct SecurityInput {
    enabled: bool,
    analysis: Option<bool>,
    cameras: Vec<String>,
    alerts: bool,
    detections: bool,
    before: Option<u8>,
    link_address: String,
    ai: AiInput,
    instructions: String,
    normal: String,
    report: ReportInput,
    home: HomeInput,
}

#[cfg(target_os = "linux")]
async fn blocking<T: Send + 'static>(
    work: impl FnOnce(config::Files) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(config::Files::locate()?))
        .await
        .map_err(|err| err.to_string())?
}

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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHealth {
    enabled: bool,
    running: bool,
    connected: bool,
    analysis: bool,
    message: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct House {
    pub alarm: Option<AlarmState>,
    pub doors: Vec<Door>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlarmState {
    pub state: String,
    pub since: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Door {
    pub name: String,
    pub open: Option<bool>,
    pub since: u64,
}

pub async fn house(agent: Option<&AgentHealth>) -> Option<House> {
    if !agent.is_some_and(|agent| agent.running) {
        return None;
    }
    #[cfg(target_os = "linux")]
    {
        blocking(|files| Ok(files.live_now().house)).await.ok()?
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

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

#[tauri::command]
pub async fn save_security_agent(
    store: State<'_, SharedSettings>,
    remote: State<'_, RemoteState>,
    input: SecurityInput,
) -> Result<SecurityAgent, String> {
    #[cfg(target_os = "linux")]
    {
        let remote = remote.hold().await;
        let link_key = remote.link_key();
        let settings = crate::settings::lock(&store)
            .read()
            .map_err(|err| err.to_string())?
            .clone();
        blocking(move |files| {
            setup::save(&files, &settings, link_key, input)?;
            setup::describe(&files)
        })
        .await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (store, remote, input);
        Err(UNSUPPORTED.into())
    }
}

pub async fn test_gotify(gotify: Gotify) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |_| setup::test_gotify(gotify)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = gotify;
        Err(UNSUPPORTED.into())
    }
}

pub async fn gotify_errors() -> BTreeMap<String, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(|_| Ok(setup::gotify_errors()))
            .await
            .unwrap_or_default()
    }
    #[cfg(not(target_os = "linux"))]
    {
        BTreeMap::new()
    }
}

pub fn old_gotify() -> Result<Option<Gotify>, String> {
    #[cfg(target_os = "linux")]
    {
        let config = config::Files::locate()?.config()?;
        Ok(config.old_gotify())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(None)
    }
}

pub fn forget_old_gotify() {
    #[cfg(target_os = "linux")]
    if let Err(err) = config::Files::locate().and_then(|files| setup::forget_old_gotify(&files)) {
        eprintln!("Ruru: the security agent keeps its old Gotify server: {err}");
    }
}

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

#[tauri::command]
pub async fn test_security_home(home: HomeInput) -> Result<Vec<HomeEntity>, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::test_home(&files, home)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = home;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub async fn try_security_report(
    id: String,
    ai: AiInput,
    report_ai: Option<AiInput>,
    reviewer: Option<String>,
    instructions: String,
    normal: String,
) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| {
            let reviewer = reviewer.as_deref();
            setup::try_report(&files, id, ai, report_ai, reviewer, &instructions, &normal)
        })
        .await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, ai, report_ai, reviewer, instructions, normal);
        Err(UNSUPPORTED.into())
    }
}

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

pub async fn follow(settings: crate::settings::Settings) {
    #[cfg(target_os = "linux")]
    if let Err(err) = blocking(move |files| setup::follow(&files, &settings)).await {
        eprintln!("Ruru: the security agent keeps its old connection: {err}");
    }
    #[cfg(not(target_os = "linux"))]
    let _ = settings;
}

pub async fn follow_frigate(url: Option<String>) {
    #[cfg(target_os = "linux")]
    if let Err(err) = blocking(move |files| setup::follow_frigate(&files, url)).await {
        eprintln!("Ruru: the security agent keeps its old Frigate address: {err}");
    }
    #[cfg(not(target_os = "linux"))]
    let _ = url;
}

pub async fn follow_remote(remote: crate::settings::RemoteSettings, link_key: String) {
    #[cfg(target_os = "linux")]
    if let Err(err) = blocking(move |files| setup::follow_remote(&files, &remote, link_key)).await {
        eprintln!("Ruru: the security agent keeps its old remote address: {err}");
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (remote, link_key);
}

pub async fn incident_link_ends(id: String) -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| Ok(incidents::link_ends(&files, &id)))
            .await
            .ok()?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        None
    }
}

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

pub async fn incident_cost(id: String) -> Result<IncidentCost, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| spent::cost(&files, &id)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

pub async fn respond_to_incident(
    id: String,
    response: Verdict,
    by: Option<String>,
) -> Result<IncidentDetail, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::respond(&files, &id, response, by)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, response, by);
        Err(UNSUPPORTED.into())
    }
}

pub async fn make_incident_video(id: String) -> Result<IncidentDetail, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::make_video(&files, &id)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

pub async fn edit_incident_video(id: String) -> Result<IncidentDetail, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| setup::edit_video(&files, &id)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = id;
        Err(UNSUPPORTED.into())
    }
}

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

pub async fn incident_footage(id: String, number: u32) -> Result<std::path::PathBuf, String> {
    #[cfg(target_os = "linux")]
    {
        blocking(move |files| incidents::footage(&files, &id, number)).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (id, number);
        Err(UNSUPPORTED.into())
    }
}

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
