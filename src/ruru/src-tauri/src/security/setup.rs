use std::{
    collections::BTreeMap,
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{self, Command, Stdio},
    time::Duration,
};

use serde::{Deserialize, Serialize};

use super::{
    AiCut, AiInput, Assessment, HomeEntity, HomeInput, HomeSettings, IncidentDetail, MailInput,
    Provider, ReportInput, ReportSettings, SecurityAgent, SecurityInput,
    ai::{self, Ai},
    assess::{self, Texts},
    config::{Config, Connection, Files, MAX_BEFORE, MAX_MINUTES, Recent},
    edit,
    frigate::Layout,
    gotify,
    home::{self, Home},
    incidents, library, links,
    mail::{self, Mail},
    now, past,
    report::{self, Writers, Written},
    review, spent,
    store::{Store, valid_id},
    wire,
};
use crate::{
    host_controls::{self, ctl, write_private},
    people::Gotify,
    settings::{MAX_TILES, MqttSettings, RemoteSettings, Settings, valid_camera_name},
};

const UNIT: &str = "ruru-security-agent.service";
const PACKAGED: &str = "/usr/lib/systemd/user/ruru-security-agent.service";
const UNPACKING: Duration = Duration::from_secs(3);
const LIMITS: [&str; 8] = [
    "CPUQuota=50%",
    "CPUWeight=10",
    "MemoryMax=1G",
    "MemorySwapMax=0",
    "OOMPolicy=continue",
    "Nice=15",
    "IOSchedulingClass=idle",
    "NoNewPrivileges=yes",
];

const MAX_DAYS: u16 = 365;

pub fn supported() -> bool {
    host_controls::installed() && Path::new(PACKAGED).is_file()
}

async fn packaged(program: &Path, unit: &Path, unpacking: Duration) -> bool {
    let both = || program.is_file() && unit.is_file();
    if both() {
        tokio::time::sleep(unpacking).await;
    }
    both()
}

pub(super) async fn starts_again() -> bool {
    packaged(Path::new("/usr/bin/ruru"), Path::new(PACKAGED), UNPACKING).await
}

fn status_path() -> Option<PathBuf> {
    Some(PathBuf::from(env::var_os("XDG_RUNTIME_DIR")?).join("ruru-security-agent.status"))
}

#[derive(Default, Serialize, Deserialize)]
struct Status {
    pid: u32,
    connected: bool,
    message: Option<String>,
    #[serde(default)]
    gotify: BTreeMap<String, String>,
}

fn read_status(pid: u32) -> Option<Status> {
    let status: Status = serde_json::from_slice(&fs::read(status_path()?).ok()?).ok()?;
    (status.pid == pid).then_some(status)
}

pub fn write_status(connected: bool, message: Option<&str>, gotify: &BTreeMap<String, String>) {
    if cfg!(test) {
        return;
    }
    let status = Status {
        pid: process::id(),
        connected,
        message: message.map(str::to_owned),
        gotify: gotify.clone(),
    };
    if let (Some(path), Ok(bytes)) = (status_path(), serde_json::to_vec(&status)) {
        let _ = write_private(&path, &bytes);
    }
}

pub fn clear_status() {
    if cfg!(test) {
        return;
    }
    if let Some(path) = status_path() {
        let _ = fs::remove_file(path);
    }
}

pub fn forget_service() {
    if cfg!(test) {
        return;
    }
    if let Err(err) = ctl(&["disable", UNIT]) {
        eprintln!("Ruru security agent: {err}");
    }
}

pub fn running() -> Option<u32> {
    ctl(&["show", "--property=MainPID", "--value", UNIT])
        .ok()?
        .trim()
        .parse()
        .ok()
        .filter(|pid| *pid != 0)
}

pub fn describe(files: &Files) -> Result<SecurityAgent, String> {
    let config = files.config()?;
    let controls = files.controls()?;
    let supported = supported();
    let active = supported && files.active();
    let pid = active.then(running).flatten();
    let status = pid.and_then(read_status).unwrap_or_default();
    let message = if active && pid.is_none() {
        Some("The security agent is not running. Choose Save to start it.".into())
    } else {
        status.message
    };
    let texts = config.texts();
    let report = describe_reports(files, &config);
    let gone = layout(files)
        .filter(|_| active)
        .map(|layout| layout.lacks(&[&config.cameras[..], &config.home.cameras].concat()))
        .unwrap_or_default();
    Ok(SecurityAgent {
        supported,
        enabled: config.enabled,
        running: pid.is_some(),
        connected: status.connected,
        message,
        analysis: controls.analysis,
        gone,
        cameras: config.cameras,
        alerts: config.alerts,
        detections: config.detections,
        before: config.before,
        link_address: config.link_address,
        ai_provider: config.ai.provider,
        ai_model: config.ai.model,
        ai_url: config.ai.url,
        ai_key_saved: !config.ai.key.is_empty(),
        instructions: texts.instructions,
        default_instructions: assess::INSTRUCTIONS.into(),
        normal: texts.normal,
        default_normal: assess::NORMAL.into(),
        assessments: assess::count(files, now()),
        assessment_limit: assess::AN_HOUR,
        report,
        home: HomeSettings {
            url: config.home.url,
            token_saved: !config.home.token.is_empty(),
            entities: config.home.entities,
            alarm: config.home.alarm,
            cameras: config.home.cameras,
            checks: assess::alarm_count(files, now()),
            check_limit: assess::ALARM_AN_HOUR,
        },
    })
}

fn layout(files: &Files) -> Option<Layout> {
    let bytes = fs::read(files.layout()).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn describe_reports(files: &Files, config: &Config) -> ReportSettings {
    let controls = files.controls().unwrap_or_default();
    let layout = layout(files);
    let reports = config.reports.clone();
    let ai = reports.ai.clone().unwrap_or_default();
    ReportSettings {
        own_ai: reports.ai.is_some(),
        ai_provider: ai.provider,
        ai_model: ai.model,
        ai_url: ai.url,
        ai_key_saved: !ai.key.is_empty(),
        instructions: config.report_texts().instructions,
        default_instructions: report::INSTRUCTIONS.into(),
        gotify: reports.gotify,
        home_assistant: reports.home_assistant,
        email: reports.email,
        mail_host: reports.mail.host,
        mail_port: reports.mail.port,
        mail_security: reports.mail.security,
        mail_username: reports.mail.username,
        mail_password_saved: !reports.mail.password.is_empty(),
        mail_from: reports.mail.from,
        mail_to: reports.mail.to.join(", "),
        keep_days: reports.keep_days,
        reviewer: config
            .reviewer()
            .map(|reviewer| reviewer.model)
            .unwrap_or_default(),
        default_reviewer: review::default_model(Provider::ClaudeCode).into(),
        targets: wire::targets(layout.as_ref(), &controls),
        target: controls.target,
        minutes: controls.minutes,
    }
}

fn apply(config: &mut Config, input: SecurityInput) -> Result<(), String> {
    if input.cameras.len() > MAX_TILES || !input.cameras.iter().all(|name| valid_camera_name(name))
    {
        return Err("A chosen camera is not valid.".into());
    }
    if !input.alerts && !input.detections {
        return Err("Choose Alerts, Detections or both.".into());
    }
    let before = input.before.unwrap_or(config.before);
    if before > MAX_BEFORE {
        return Err(format!(
            "Start from 0 to {MAX_BEFORE} seconds before the trigger."
        ));
    }
    config.ai.set(input.ai)?;
    set_texts(config, &input.instructions, &input.normal)?;
    apply_reports(config, input.report)?;
    if input.home.cameras.len() > MAX_TILES
        || !input
            .home
            .cameras
            .iter()
            .all(|name| valid_camera_name(name))
    {
        return Err("A chosen alarm camera is not valid.".into());
    }
    config.home.set(input.home)?;
    config.link_address = links::normalise(&input.link_address)?;
    config.enabled = input.enabled;
    config.cameras = input.cameras;
    config.alerts = input.alerts;
    config.detections = input.detections;
    config.before = before;
    Ok(())
}

fn apply_reports(config: &mut Config, input: ReportInput) -> Result<(), String> {
    if !(1..=MAX_DAYS).contains(&input.keep_days) {
        return Err(format!(
            "Keep incidents and reports from 1 to {MAX_DAYS} days."
        ));
    }
    let reports = &mut config.reports;
    reports.ai = match input.ai {
        Some(ai) => {
            let mut own = reports.ai.take().unwrap_or_default();
            own.set(ai).map_err(|err| format!("Reports: {err}"))?;
            Some(own)
        }
        None => None,
    };
    reports.instructions = assess::edited(
        "Report instructions",
        &input.instructions,
        report::INSTRUCTIONS,
    )?;
    if input.email || input.mail.host.trim().is_empty() {
        reports.mail.set(input.mail)?;
    }
    if input.email && !reports.mail.chosen() {
        return Err("Enter the mail server to send reports by email.".into());
    }
    reports.gotify = input.gotify;
    reports.home_assistant = input.home_assistant;
    reports.email = input.email;
    reports.keep_days = input.keep_days;
    if let Some(reviewer) = input.reviewer {
        config.reports.reviewer = edited_reviewer(&reviewer, config.report_ai().provider)?;
    }
    Ok(())
}

fn edited_reviewer(model: &str, provider: Provider) -> Result<Option<String>, String> {
    let model = model.trim();
    if model == review::default_model(provider) {
        return Ok(None);
    }
    if !model.is_empty() {
        ai::valid_model(model).map_err(|err| format!("Second AI: {err}"))?;
    }
    Ok(Some(model.into()))
}

fn set_texts(config: &mut Config, instructions: &str, normal: &str) -> Result<(), String> {
    config.instructions = assess::edited(
        "Live assessment instructions",
        instructions,
        assess::INSTRUCTIONS,
    )?;
    config.normal = assess::edited("What is normal at home", normal, assess::NORMAL)?;
    Ok(())
}

fn connection(mqtt: &MqttSettings) -> Result<Option<Connection>, String> {
    if !mqtt.enabled || mqtt.host.is_empty() || mqtt.device_id.is_empty() {
        return Ok(None);
    }
    Ok(Some(Connection {
        host: mqtt.host.clone(),
        port: mqtt.port,
        tls: mqtt.tls,
        username: mqtt.username.clone(),
        password: crate::mqtt::saved_password(mqtt)?,
        device_id: mqtt.device_id.clone(),
        discovery_prefix: mqtt.discovery_prefix.clone(),
        frigate_prefix: mqtt.frigate_prefix.clone(),
    }))
}

fn set(
    config: &mut Config,
    settings: &Settings,
    link_key: String,
    input: SecurityInput,
) -> Result<(), String> {
    apply(config, input)?;
    config.remote_address = remote_address(settings.remote.as_ref());
    config.link_key = link_key;
    Ok(())
}

pub fn save(
    files: &Files,
    settings: &Settings,
    link_key: String,
    input: SecurityInput,
) -> Result<(), String> {
    if !supported() {
        return Err("The security agent needs Ruru’s Ubuntu .deb.".into());
    }
    let analysis = input.analysis;
    {
        let _lock = files.lock()?;
        let mut config = files.config()?;
        set(&mut config, settings, link_key, input)?;
        if config.enabled {
            config.connection = connection(&settings.mqtt)?;
            if config.connection.is_none() {
                return Err(
                    "Save your Home Assistant connection before turning on the security agent."
                        .into(),
                );
            }
            config.frigate_url = settings.frigate_url.clone();
            if config.frigate_url.is_none() {
                return Err("Save your Frigate URL before turning on the security agent.".into());
            }
            files.set_active(true)?;
        }
        files.save_config(&config)?;
        if config.enabled {
            ctl(&["daemon-reload"])?;
            ctl(&["enable", UNIT])?;
        }
        if files.active() {
            ctl(&["--no-block", "start", UNIT])?;
        }
    }
    if let Some(analysis) = analysis {
        files.change_controls(|controls| controls.analysis = analysis)?;
    }
    Ok(())
}

pub fn follow(files: &Files, settings: &Settings) -> Result<(), String> {
    if !files.exists() {
        return Ok(());
    }
    let _lock = files.lock()?;
    let mut config = files.config()?;
    if !config.enabled {
        return Ok(());
    }
    config.connection = connection(&settings.mqtt)?;
    config.frigate_url = settings.frigate_url.clone();
    files.save_config(&config)
}

pub fn follow_frigate(files: &Files, url: Option<String>) -> Result<(), String> {
    if !files.exists() {
        return Ok(());
    }
    let _lock = files.lock()?;
    let mut config = files.config()?;
    if !config.enabled {
        return Ok(());
    }
    config.frigate_url = url;
    files.save_config(&config)
}

fn remote_address(remote: Option<&RemoteSettings>) -> String {
    remote
        .filter(|remote| remote.enabled)
        .map(|remote| remote.address.clone())
        .unwrap_or_default()
}

pub fn follow_remote(
    files: &Files,
    remote: &RemoteSettings,
    link_key: String,
) -> Result<(), String> {
    if !files.exists() {
        return Ok(());
    }
    let _lock = files.lock()?;
    let mut config = files.config()?;
    let address = remote_address(Some(remote));
    if config.remote_address == address && config.link_key == link_key {
        return Ok(());
    }
    config.remote_address = address;
    config.link_key = link_key;
    files.save_config(&config)
}

#[derive(Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug, PartialEq))]
enum Job {
    Gotify(Gotify),
    Ai(Ai),
    Past {
        incident: String,
        ai: Ai,
        texts: Texts,
    },
    Mail(Mail),
    Home(Home),
    Edit {
        id: String,
        ai: Ai,
        texts: Texts,
    },
    Report {
        id: String,
        ai: Ai,
        reviewer: Option<Ai>,
        texts: Texts,
    },
}

const MAX_JOB: u64 = 128 * 1024;

fn run_apart(job: &Job, seconds: u8) -> Result<Vec<u8>, String> {
    if !supported() {
        return Err("The security agent needs Ruru’s Ubuntu .deb.".into());
    }
    let mut command = Command::new("/usr/bin/systemd-run");
    command.args(["--user", "--quiet", "--collect", "--wait", "--pipe"]);
    command.args(LIMITS.iter().map(|limit| format!("--property={limit}")));
    let mut child = command
        .args([
            &format!("--property=RuntimeMaxSec={seconds}"),
            "/usr/bin/ruru",
            "--security-agent-test",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("Could not start the test: {err}"))?;
    let bytes = serde_json::to_vec(job).map_err(|err| err.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(&bytes);
    }
    let output = child.wait_with_output().map_err(|err| err.to_string())?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let error = String::from_utf8_lossy(&output.stderr);
    let error = error.trim().trim_start_matches("Ruru: ");
    Err(if error.is_empty() {
        "The test did not finish.".into()
    } else {
        error.into()
    })
}

pub fn test_gotify(gotify: Gotify) -> Result<(), String> {
    run_apart(&Job::Gotify(gotify), 20).map(|_| ())
}

pub fn forget_old_gotify(files: &Files) -> Result<(), String> {
    if !files.exists() {
        return Ok(());
    }
    let _lock = files.lock()?;
    let mut config = files.config()?;
    if config.gotify_url.is_empty() && config.gotify_token.is_empty() {
        return Ok(());
    }
    config.gotify_url.clear();
    config.gotify_token.clear();
    files.save_config(&config)
}

pub fn gotify_errors() -> BTreeMap<String, String> {
    running()
        .and_then(read_status)
        .map(|status| status.gotify)
        .unwrap_or_default()
}

const HOME_SECONDS: u8 = 30;

pub fn test_home(files: &Files, input: HomeInput) -> Result<Vec<HomeEntity>, String> {
    let mut home = files.config()?.home;
    home.sign_in(&input.url, input.token)?;
    home.alarm = input.alarm;
    home.entities = input.entities;
    home.entities.truncate(home::MAX_ENTITIES);
    if home.url.is_empty() || home.token.is_empty() {
        return Err("Enter the Home Assistant address and token.".into());
    }
    let found = run_apart(&Job::Home(home), HOME_SECONDS)?;
    serde_json::from_slice(&found).map_err(|_| "The test did not finish.".into())
}

const AI_SECONDS: u8 = 80;

fn chosen_ai(files: &Files, input: AiInput) -> Result<Ai, String> {
    let mut ai = files.config()?.ai;
    ai.set(input)?;
    if ai.chosen() {
        Ok(ai)
    } else {
        Err("Choose an AI.".into())
    }
}

pub fn test_ai(files: &Files, ai: AiInput, reports: bool) -> Result<Assessment, String> {
    let ai = if reports {
        report_ai(files, ai)?
    } else {
        chosen_ai(files, ai)?
    };
    read_answer(&run_apart(&Job::Ai(ai), AI_SECONDS)?)
}

fn report_ai(files: &Files, input: AiInput) -> Result<Ai, String> {
    let mut ai = files.config()?.reports.ai.unwrap_or_default();
    ai.set(input)?;
    if ai.chosen() {
        Ok(ai)
    } else {
        Err("Choose an AI for reports.".into())
    }
}

pub fn try_past(
    files: &Files,
    incident: String,
    ai: AiInput,
    instructions: &str,
    normal: &str,
) -> Result<Assessment, String> {
    if !valid_id(&incident) {
        return Err("That incident cannot be tried.".into());
    }
    let mut config = Config {
        ai: chosen_ai(files, ai)?,
        ..Config::default()
    };
    set_texts(&mut config, instructions, normal)?;
    let job = Job::Past {
        incident,
        texts: config.texts(),
        ai: config.ai,
    };
    read_answer(&run_apart(&job, AI_SECONDS)?)
}

const REPORT_SECONDS: u8 = 250;
const MAIL_SECONDS: u8 = 130;

pub fn test_mail(files: &Files, input: MailInput) -> Result<(), String> {
    run_apart(&Job::Mail(typed_mail(files, input)?), MAIL_SECONDS).map(|_| ())
}

fn typed_mail(files: &Files, input: MailInput) -> Result<Mail, String> {
    let mut mail = files.config()?.reports.mail;
    mail.set(input)?;
    if mail.chosen() {
        Ok(mail)
    } else {
        Err("Enter the mail server.".into())
    }
}

pub fn try_report(
    files: &Files,
    id: String,
    live: AiInput,
    own: Option<AiInput>,
    reviewer: Option<&str>,
    instructions: &str,
    normal: &str,
) -> Result<String, String> {
    if !valid_id(&id) {
        return Err("That incident cannot be tried.".into());
    }
    let ai = match own {
        Some(own) => report_ai(files, own)?,
        None => chosen_ai(files, live)?,
    };
    let mut config = Config {
        ai,
        ..Config::default()
    };
    if let Some(reviewer) = reviewer {
        config.reports.reviewer = edited_reviewer(reviewer, config.ai.provider)?;
    }
    let Writers { ai, reviewer } = config.writers();
    let edited = |name, text, own: &str| {
        assess::edited(name, text, own).map(|text| text.unwrap_or_else(|| own.into()))
    };
    let texts = Texts {
        instructions: edited("Report instructions", instructions, report::INSTRUCTIONS)?,
        normal: edited("What is normal at home", normal, assess::NORMAL)?,
    };
    let job = Job::Report {
        id: id.clone(),
        ai,
        reviewer,
        texts,
    };
    let output = run_apart(&job, REPORT_SECONDS)?;
    let written: Written =
        serde_json::from_slice(&output).map_err(|_| "The test did not finish.")?;
    library::open(files, &id, Some(written))
}

const EDIT_SECONDS: u8 = 140;

pub fn edit_video(files: &Files, id: &str) -> Result<IncidentDetail, String> {
    let job = edit_job(files, id)?;
    let output = run_apart(&job, EDIT_SECONDS)?;
    let cut: AiCut = serde_json::from_slice(&output).map_err(|_| "The AI did not finish.")?;
    Store::open(files.incidents())
        .and_then(|store| store.save_edit(id, &cut))
        .map_err(|err| format!("The AI’s cut could not be saved: {err}"))?;
    incidents::open(files, id)
}

fn edit_job(files: &Files, id: &str) -> Result<Job, String> {
    if !valid_id(id) {
        return Err("That incident is no longer here.".into());
    }
    edit::ready(files, id)?;
    let config = files.config()?;
    let ai = config.report_ai().clone();
    if !config.enabled || !ai.chosen() {
        return Err("Choose an AI in Settings → Security agent first.".into());
    }
    Ok(Job::Edit {
        id: id.into(),
        ai,
        texts: config.report_texts(),
    })
}

pub fn analyse_recent(files: &Files, target: String, minutes: u8) -> Result<(), String> {
    if !files.config()?.enabled || running().is_none() {
        return Err("Turn on the security agent and save first.".into());
    }
    ask_recent(files, target, minutes)
}

fn ask_recent(files: &Files, target: String, minutes: u8) -> Result<(), String> {
    if !(1..=MAX_MINUTES).contains(&minutes) {
        return Err(format!("Choose from 1 to {MAX_MINUTES} minutes."));
    }
    let offered = describe_reports(files, &files.config()?).targets;
    if !offered.contains(&target) {
        return Err("Frigate no longer has those cameras.".into());
    }
    files.ask_recent(&Recent {
        target,
        minutes,
        at: now(),
    })
}

fn read_answer(output: &[u8]) -> Result<Assessment, String> {
    serde_json::from_slice(output).map_err(|_| "The test did not finish.".into())
}

pub fn run_test() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .take(MAX_JOB)
        .read_to_string(&mut input)
        .map_err(|err| err.to_string())?;
    let job: Job = serde_json::from_str(&input).map_err(|err| err.to_string())?;
    let files = Files::locate()?;
    fn wrote(answer: &impl Serialize) -> Result<Option<String>, String> {
        serde_json::to_string(answer)
            .map(Some)
            .map_err(|err| err.to_string())
    }
    let answer = tauri::async_runtime::block_on(async {
        match job {
            Job::Gotify(gotify) => {
                let client = gotify::client()?;
                gotify::send(&client, &gotify, &gotify::test_payload())
                    .await
                    .map(|()| None)
            }
            Job::Home(home) => wrote(&home::list(&home).await?),
            Job::Mail(mail) => mail.send(mail::test_letter()).await.map(|()| None),
            Job::Report {
                id,
                ai,
                reviewer,
                texts,
            } => library::again(files, &id, Writers { ai, reviewer }, texts)
                .await
                .and_then(|written| wrote(&written)),
            Job::Edit { id, ai, texts } => {
                let cut = edit::choose(files, &id, ai, texts).await;
                spent::flush(Duration::from_secs(1));
                wrote(&cut?)
            }
            Job::Ai(ai) => assess::test(&ai, &files)
                .await
                .and_then(|answer| wrote(&answer)),
            Job::Past {
                incident,
                ai,
                texts,
            } => past::again(files, &incident, ai, texts)
                .await
                .and_then(|answer| wrote(&answer)),
        }
    })?;
    if let Some(answer) = answer {
        println!("{answer}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{MailSecurity, Provider, store::TestDir};

    const PACKAGE: &str = include_str!("../../security-agent/ruru-security-agent.service");

    fn input() -> SecurityInput {
        SecurityInput {
            home: HomeInput::default(),
            enabled: true,
            analysis: None,
            cameras: vec!["yard".into()],
            alerts: true,
            detections: false,
            before: None,
            link_address: "http://wall.local:8790/".into(),
            ai: AiInput {
                provider: Provider::OpenAi,
                model: "eyes-1".into(),
                url: String::new(),
                key: Some("key".into()),
            },
            instructions: assess::INSTRUCTIONS.into(),
            normal: "A cat.".into(),
            report: ReportInput {
                ai: None,
                instructions: report::INSTRUCTIONS.into(),
                gotify: true,
                home_assistant: true,
                email: true,
                mail: mail(),
                keep_days: 14,
                reviewer: None,
            },
        }
    }

    fn mail() -> MailInput {
        MailInput {
            host: "mail.local".into(),
            port: 465,
            security: MailSecurity::Tls,
            username: "me".into(),
            password: Some("mail secret".into()),
            from: "ruru@home.local".into(),
            to: "me@home.local".into(),
        }
    }

    #[test]
    fn an_ai_cut_needs_a_whole_video_and_an_ai() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let store = Store::open(files.incidents()).unwrap();
        let mut incident = report::tests::incident();
        store.save(&incident).unwrap();
        let id = incident.id.clone();
        let refused = || edit_job(&files, &id).unwrap_err();
        assert!(edit_job(&files, "../x").is_err());
        assert_eq!(refused(), "This incident has no video yet.");
        let piece = crate::security::FootagePiece {
            camera: "yard".into(),
            from: 1_000_000,
            to: 1_020_000,
            at: 0,
            tracked: None,
        };
        let made = crate::security::Footage {
            pieces: vec![piece],
            ..Default::default()
        };
        store.list_footage(&id, &made).unwrap();
        files.save_config(&Config::default()).unwrap();
        assert!(refused().starts_with("Choose an AI"));
        let mut config = Config {
            enabled: true,
            ..Config::default()
        };
        config.ai.set(input().ai).unwrap();
        files.save_config(&config).unwrap();
        let Ok(Job::Edit { ai, .. }) = edit_job(&files, &id) else {
            panic!("it can be asked for");
        };
        assert_eq!(ai.model, "eyes-1");
        incident.ended = None;
        store.save(&incident).unwrap();
        assert!(refused().contains("still going on"));

        let cut = AiCut {
            at: 1300,
            model: "eyes-1".into(),
            scenes: Vec::new(),
        };
        store.save_edit(&id, &cut).unwrap();
        assert_eq!(incidents::open(&files, &id).unwrap().edit, Some(cut));
        assert!(store.edit("../x").is_err());
    }

    #[test]
    fn one_off_work_has_the_service_s_limits() {
        for limit in LIMITS {
            assert!(PACKAGE.lines().any(|line| line == limit), "{limit}");
        }
        assert!(!PACKAGE.contains("graphical-session"));
        assert!(!PACKAGE.contains("ruru.service"));
    }

    #[test]
    fn the_ai_and_the_owner_s_texts_are_saved_and_the_key_stays_in_rust() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut config = Config::default();
        apply(&mut config, input()).unwrap();
        assert_eq!(config.instructions, None, "Ruru's own");
        assert_eq!(config.normal.as_deref(), Some("A cat."));
        files.save_config(&config).unwrap();
        let shown = serde_json::to_value(describe(&files).unwrap()).unwrap();
        assert_eq!(shown["aiProvider"], "openai");
        assert_eq!(shown["aiKeySaved"], true);
        assert_eq!(shown["normal"], "A cat.");
        assert_eq!(shown["instructions"], shown["defaultInstructions"]);
        assert_eq!(shown["assessmentLimit"], 30);
        assert_eq!(shown["before"], 5, "a page without it changes nothing");
        for (before, kept) in [(0, 0), (60, 60), (61, 60)] {
            let input = SecurityInput {
                before: Some(before),
                ..input()
            };
            assert_eq!(apply(&mut config, input).is_ok(), before == kept);
            assert_eq!(config.before, kept);
        }
        assert!(!shown.to_string().contains("\"key\""));
        let typed = AiInput {
            key: None,
            ..input().ai
        };
        assert_eq!(chosen_ai(&files, typed).unwrap().key, "key");
        let none = AiInput {
            provider: Provider::None,
            ..input().ai
        };
        assert!(chosen_ai(&files, none).is_err());
        assert!(try_past(&files, "../x".into(), input().ai, "", "").is_err());
    }

    #[test]
    fn reports_have_their_own_ai_and_keep_the_mail_password_in_rust() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut config = Config::default();
        apply(&mut config, input()).unwrap();
        assert!(config.report_ai() == &config.ai, "the live one");
        let mut own = input();
        own.report.ai = Some(AiInput {
            provider: Provider::OpenRouter,
            key: Some("report-key".into()),
            ..input().ai
        });
        own.report.instructions = "Be brief.".into();
        own.report.mail.password = None;
        apply(&mut config, own.clone()).unwrap();
        assert_eq!(config.report_ai().key, "report-key");
        assert_eq!(config.report_texts().instructions, "Be brief.");
        assert_eq!(config.report_texts().normal, "A cat.");
        assert_eq!(config.reports.mail.password, "mail secret");
        files.save_config(&config).unwrap();
        let shown = serde_json::to_value(describe(&files).unwrap()).unwrap();
        assert_eq!(shown["report"]["ownAi"], true);
        assert_eq!(shown["report"]["mailPasswordSaved"], true);
        assert_eq!(shown["report"]["keepDays"], 14);
        let typed = AiInput {
            provider: Provider::OpenRouter,
            key: None,
            ..input().ai
        };
        assert_eq!(report_ai(&files, typed.clone()).unwrap().key, "report-key");
        assert!(chosen_ai(&files, typed).is_err(), "each has its own key");
        assert!(!shown.to_string().contains("mail secret"));
        assert!(!shown.to_string().contains("report-key"));

        own.report.keep_days = 0;
        assert!(apply(&mut config, own.clone()).unwrap_err().contains("365"));
        own.report.keep_days = 30;
        own.report.mail.host = String::new();
        assert!(apply(&mut config, own).unwrap_err().contains("mail server"));
    }

    #[test]
    fn saved_mail_and_ai_secrets_are_never_sent_somewhere_new() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut config = Config::default();
        apply(&mut config, input()).unwrap();
        files.save_config(&config).unwrap();
        let same = MailInput {
            password: None,
            ..mail()
        };
        assert_eq!(
            typed_mail(&files, same.clone()).unwrap().password,
            "mail secret"
        );
        for moved in [
            MailInput {
                host: "other.local".into(),
                ..same.clone()
            },
            MailInput {
                port: 587,
                ..same.clone()
            },
            MailInput {
                security: MailSecurity::Starttls,
                ..same.clone()
            },
            MailInput {
                username: "you".into(),
                ..same
            },
        ] {
            let refused = typed_mail(&files, moved.clone()).err().unwrap();
            assert!(refused.contains("password again"), "{refused}");
            let mut changed = input();
            changed.report.mail = moved;
            assert!(apply(&mut config.clone(), changed).is_err());
        }
        let mut changed = input();
        changed.ai = AiInput {
            provider: Provider::OpenRouter,
            key: None,
            ..changed.ai
        };
        assert!(chosen_ai(&files, changed.ai.clone()).is_err());
        assert!(apply(&mut config, changed).is_err());
    }

    #[test]
    fn mail_fields_hidden_with_email_off_do_not_stop_a_save() {
        let mut config = Config::default();
        let mut off = input();
        off.report.email = false;
        off.report.mail = MailInput {
            port: 0,
            password: None,
            from: String::new(),
            ..mail()
        };
        apply(&mut config, off.clone()).unwrap();
        assert!(!config.reports.email && !config.reports.mail.chosen());

        apply(&mut config, input()).unwrap();
        apply(&mut config, off.clone()).unwrap();
        assert!(!config.reports.email);
        assert_eq!(config.reports.mail.port, 465, "the saved server stays");
        assert_eq!(config.reports.mail.password, "mail secret");
        off.report.mail.host = String::new();
        apply(&mut config, off).unwrap();
        assert!(config.reports.mail.password.is_empty(), "cleared");
    }

    #[test]
    fn settings_leave_a_request_for_recent_events_to_the_agent() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        assert!(ask_recent(&files, "All cameras".into(), 0).is_err());
        assert!(ask_recent(&files, "gone".into(), 5).is_err());
        ask_recent(&files, "All cameras".into(), 5).unwrap();
        assert_eq!(files.take_recent().unwrap().minutes, 5);
        assert!(files.take_recent().is_none(), "taken once");
    }

    #[test]
    fn bad_input_is_refused() {
        let refused = |input: SecurityInput| apply(&mut Config::default(), input).unwrap_err();
        assert!(
            refused(SecurityInput {
                alerts: false,
                ..input()
            })
            .contains("Alerts")
        );
        assert!(
            refused(SecurityInput {
                cameras: vec![" ".into()],
                ..input()
            })
            .contains("camera")
        );
        assert!(
            refused(SecurityInput {
                link_address: "wall".into(),
                ..input()
            })
            .contains("http")
        );
    }

    #[test]
    fn the_agent_follows_the_wall_s_frigate_and_broker_while_on() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut settings = Settings {
            frigate_url: Some("http://frigate:5000".into()),
            ..Settings::default()
        };
        settings.mqtt.enabled = true;
        settings.mqtt.host = "broker".into();
        settings.mqtt.device_id = "0123456789ab".into();
        follow(&files, &settings).unwrap();
        assert!(!files.exists(), "never set up");
        files.save_config(&Config::default()).unwrap();
        follow(&files, &settings).unwrap();
        assert!(files.config().unwrap().connection.is_none());
        files
            .save_config(&Config {
                enabled: true,
                ..Config::default()
            })
            .unwrap();
        follow(&files, &settings).unwrap();
        let config = files.config().unwrap();
        assert_eq!(config.frigate_url.as_deref(), Some("http://frigate:5000"));
        assert_eq!(config.connection.unwrap().host, "broker");
        follow_frigate(&files, Some("http://other:5000".into())).unwrap();
        let config = files.config().unwrap();
        assert_eq!(config.frigate_url.as_deref(), Some("http://other:5000"));
        assert_eq!(config.connection.unwrap().host, "broker");
        settings.mqtt.enabled = false;
        follow(&files, &settings).unwrap();
        assert!(files.config().unwrap().connection.is_none());
    }

    #[test]
    fn the_agent_learns_the_remote_address_only_while_it_is_on() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        let mut remote = RemoteSettings {
            enabled: true,
            address: "https://ruru.example.net".into(),
            ..RemoteSettings::default()
        };
        follow_remote(&files, &remote, "one".into()).unwrap();
        assert!(!files.exists(), "never set up");
        files.save_config(&Config::default()).unwrap();
        let known = || {
            let config = files.config().unwrap();
            (config.remote_address, config.link_key)
        };
        follow_remote(&files, &remote, "one".into()).unwrap();
        assert_eq!(known(), ("https://ruru.example.net".into(), "one".into()));
        follow_remote(&files, &remote, "two".into()).unwrap();
        assert_eq!(known().1, "two", "after a new password");
        remote.enabled = false;
        follow_remote(&files, &remote, String::new()).unwrap();
        assert_eq!(known(), (String::new(), String::new()));
    }

    #[test]
    fn the_gotify_server_of_an_older_ruru_is_the_owner_s_and_then_forgotten() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        forget_old_gotify(&files).unwrap();
        assert!(!files.exists(), "never set up");
        let old = Config {
            gotify_url: "https://gotify.local".into(),
            gotify_token: "token".into(),
            ..Config::default()
        };
        files.save_config(&old).unwrap();
        let people = files.people(&files.config().unwrap()).unwrap();
        assert_eq!(people[0].gotify, old.old_gotify());
        assert_eq!(people[0].id, crate::people::OWNER);
        forget_old_gotify(&files).unwrap();
        assert_eq!(files.config().unwrap().old_gotify(), None);
        let saved = fs::read_to_string(dir.0.join("agent.json")).unwrap();
        assert!(!saved.contains("token\":\"token"), "{saved}");
    }

    #[test]
    fn turning_the_agent_on_gives_it_the_remote_address() {
        let settings = Settings {
            remote: Some(RemoteSettings {
                enabled: true,
                address: "https://ruru.example.net".into(),
                ..RemoteSettings::default()
            }),
            ..Settings::default()
        };
        let mut config = Config::default();
        set(&mut config, &settings, "key".into(), input()).unwrap();
        assert!(config.enabled);
        assert_eq!(config.remote_address, "https://ruru.example.net");
        assert_eq!(config.link_key, "key");
        set(&mut config, &Settings::default(), String::new(), input()).unwrap();
        assert_eq!(config.remote_address, "");
    }

    #[test]
    fn the_second_ai_is_saved_only_when_it_is_not_the_default() {
        let mut config = Config::default();
        let mut given = input();
        let mut save = |config: &mut Config, reviewer: Option<&str>| {
            given.report.reviewer = reviewer.map(Into::into);
            apply(config, given.clone()).map(|()| config.reports.reviewer.clone())
        };
        assert_eq!(save(&mut config, Some("")), Ok(None), "off is the default");
        assert_eq!(save(&mut config, Some(" m-2 ")), Ok(Some("m-2".into())));
        assert_eq!(save(&mut config, None), Ok(Some("m-2".into())), "kept");
        assert!(
            save(&mut config, Some("--x"))
                .unwrap_err()
                .contains("Second AI")
        );
        let claude = Provider::ClaudeCode;
        assert_eq!(edited_reviewer("claude-opus-5-6", claude), Ok(None));
        assert_eq!(edited_reviewer("", claude), Ok(Some(String::new())));
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        for (provider, reviewer) in [(Provider::None, ""), (claude, "m-2")] {
            config.ai.provider = provider;
            files.save_config(&config).unwrap();
            let shown = serde_json::to_value(describe(&files).unwrap()).unwrap();
            assert_eq!(shown["report"]["reviewer"], reviewer);
            assert_eq!(shown["report"]["defaultReviewer"], "claude-opus-5-6");
        }
    }

    #[tokio::test]
    async fn a_ruru_without_the_service_does_not_start_as_the_agent() {
        let dir = TestDir::new();
        let (program, unit) = (dir.0.join("ruru"), dir.0.join("agent.service"));
        let soon = Duration::from_millis(50);
        assert!(!packaged(&program, &unit, soon).await, "removed");
        fs::write(&program, "").unwrap();
        assert!(!packaged(&program, &unit, soon).await, "too old for it");
        fs::write(&unit, "").unwrap();
        assert!(packaged(&program, &unit, soon).await, "updated");
        let (answer, ()) = tokio::join!(packaged(&program, &unit, soon), async {
            fs::remove_file(&unit).unwrap();
        });
        assert!(!answer, "the service goes last");
    }
}
