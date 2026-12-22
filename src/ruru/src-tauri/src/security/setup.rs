//! Turning the service on and off, and what Settings shows about it. This
//! runs in the wall; everything that sends or fetches runs in the service or
//! in a one-off unit with the same limits.

use std::{
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{self, Command, Stdio},
};

use serde::{Deserialize, Serialize};

use super::{
    AiInput, Assessment, SecurityAgent, SecurityInput,
    ai::Ai,
    assess::{self, Texts},
    config::{Config, Connection, Files},
    gotify::{self, Gotify},
    links, now, past,
    store::valid_id,
};
use crate::{
    host_controls::{self, ctl, write_private},
    settings::{MAX_TILES, MqttSettings, Settings, normalise_frigate_url, valid_camera_name},
};

const UNIT: &str = "ruru-security-agent.service";
const PACKAGED: &str = "/usr/lib/systemd/user/ruru-security-agent.service";
/// The service's limits, for one-off work. The unit has the same ones.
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

/// Whether this is the Ubuntu `.deb`, which brings the service.
pub fn supported() -> bool {
    host_controls::installed() && Path::new(PACKAGED).is_file()
}

fn status_path() -> Option<PathBuf> {
    Some(PathBuf::from(env::var_os("XDG_RUNTIME_DIR")?).join("ruru-security-agent.status"))
}

#[derive(Default, Serialize, Deserialize)]
struct Status {
    pid: u32,
    connected: bool,
    message: Option<String>,
}

/// Leaves the service's state where Settings reads it.
pub fn write_status(connected: bool, message: Option<&str>) {
    if cfg!(test) {
        return;
    }
    let status = Status {
        pid: process::id(),
        connected,
        message: message.map(str::to_owned),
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

/// Stops the service starting at sign-in, once it has nothing left to do.
pub fn forget_service() {
    if cfg!(test) {
        return;
    }
    if let Err(err) = ctl(&["disable", UNIT]) {
        eprintln!("Ruru security agent: {err}");
    }
}

fn running() -> Option<u32> {
    ctl(&["show", "--property=MainPID", "--value", UNIT])
        .ok()?
        .trim()
        .parse()
        .ok()
        .filter(|pid| *pid != 0)
}

/// What Settings shows. Blocks.
pub fn describe(files: &Files) -> Result<SecurityAgent, String> {
    let config = files.config()?;
    let controls = files.controls()?;
    let supported = supported();
    let active = supported && files.active();
    let pid = active.then(running).flatten();
    let status = pid
        .and_then(|pid| {
            let status: Status = serde_json::from_slice(&fs::read(status_path()?).ok()?).ok()?;
            (status.pid == pid).then_some(status)
        })
        .unwrap_or_default();
    let message = if active && pid.is_none() {
        Some("The security agent is not running. Choose Save to start it.".into())
    } else {
        status.message
    };
    let texts = config.texts();
    Ok(SecurityAgent {
        supported,
        enabled: config.enabled,
        running: pid.is_some(),
        connected: status.connected,
        message,
        analysis: controls.analysis,
        cameras: config.cameras,
        alerts: config.alerts,
        detections: config.detections,
        gotify_url: config.gotify_url,
        gotify_token_saved: !config.gotify_token.is_empty(),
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
    })
}

/// Checks a Gotify address as typed. Empty sends nothing there.
fn normalise_gotify(input: &str) -> Result<String, String> {
    if input.trim().is_empty() {
        return Ok(String::new());
    }
    normalise_frigate_url(input)
        .map_err(|_| "Enter a Gotify URL starting with http:// or https://.".into())
}

fn checked_token(token: Option<String>) -> Result<Option<String>, String> {
    let token = token.map(|token| token.trim().to_string());
    match token {
        Some(token) if token.len() > 256 || !token.bytes().all(|b| b.is_ascii_graphic()) => {
            Err("That Gotify token is not valid.".into())
        }
        token => Ok(token.filter(|token| !token.is_empty())),
    }
}

/// Puts what the page sent into `config`. A missing token keeps the saved
/// one, but only for the server it was saved for.
fn apply(config: &mut Config, input: SecurityInput) -> Result<(), String> {
    if input.cameras.len() > MAX_TILES || !input.cameras.iter().all(|name| valid_camera_name(name))
    {
        return Err("A chosen camera is not valid.".into());
    }
    if !input.alerts && !input.detections {
        return Err("Choose Alerts, Detections or both.".into());
    }
    let url = normalise_gotify(&input.gotify_url)?;
    let token = checked_token(input.gotify_token)?;
    if url != config.gotify_url {
        config.gotify_token.clear();
    }
    if let Some(token) = token {
        config.gotify_token = token;
    }
    if url.is_empty() {
        config.gotify_token.clear();
    } else if config.gotify_token.is_empty() {
        return Err("Enter the Gotify application token.".into());
    }
    config.ai.set(input.ai)?;
    set_texts(config, &input.instructions, &input.normal)?;
    config.gotify_url = url;
    config.link_address = links::normalise(&input.link_address)?;
    config.enabled = input.enabled;
    config.cameras = input.cameras;
    config.alerts = input.alerts;
    config.detections = input.detections;
    Ok(())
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

/// The wall's saved connection as the agent uses it, or `None` while it is
/// off. Reads the keychain, so it blocks.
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

/// Saves what the page sent and turns the service on or off. Blocks.
pub fn save(files: &Files, settings: &Settings, input: SecurityInput) -> Result<(), String> {
    if !supported() {
        return Err("The security agent needs Ruru’s Ubuntu .deb.".into());
    }
    let analysis = input.analysis;
    {
        let _lock = files.lock()?;
        let mut config = files.config()?;
        apply(&mut config, input)?;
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
        // A running agent follows the files. One that is off but was never
        // cleaned up is started to do so.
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

/// Hands a changed Frigate address or Home Assistant connection to the
/// agent. Blocks.
pub fn follow(files: &Files, settings: &Settings) -> Result<(), String> {
    if !files.exists() {
        return Ok(());
    }
    let _lock = files.lock()?;
    let mut config = files.config()?;
    if !config.enabled {
        // It may still need the old connection to clean up.
        return Ok(());
    }
    config.connection = connection(&settings.mqtt)?;
    config.frigate_url = settings.frigate_url.clone();
    files.save_config(&config)
}

/// What Settings hands to a one-off unit, over standard input so no token,
/// key or instruction shows in a process list.
#[derive(Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug, PartialEq))]
enum Job {
    Gotify {
        url: String,
        token: String,
    },
    Ai(Ai),
    Past {
        incident: String,
        ai: Ai,
        texts: Texts,
    },
}

/// The largest [`Job`] read, in bytes.
const MAX_JOB: u64 = 128 * 1024;

/// Runs a job in a one-off unit with the service's limits, giving back what it
/// wrote. Blocks.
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
        // A unit that failed to start explains itself on standard error.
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

/// Runs **Test** beside Gotify. Blocks.
pub fn test_gotify(files: &Files, url: &str, token: Option<String>) -> Result<(), String> {
    run_apart(&gotify_job(&files.config()?, url, token)?, 20).map(|_| ())
}

/// How long a job that asks the AI may take, in seconds: the answer's 60 and
/// what comes around it.
const AI_SECONDS: u8 = 80;

/// The AI in Settings, with the saved key when none was typed.
fn chosen_ai(files: &Files, input: AiInput) -> Result<Ai, String> {
    let mut ai = files.config()?.ai;
    ai.set(input)?;
    if ai.chosen() {
        Ok(ai)
    } else {
        Err("Choose an AI.".into())
    }
}

/// Runs **Test** beside the AI. Blocks.
pub fn test_ai(files: &Files, ai: AiInput) -> Result<Assessment, String> {
    read_answer(&run_apart(&Job::Ai(chosen_ai(files, ai)?), AI_SECONDS)?)
}

/// Runs **Try on a past incident**. Blocks.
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

fn read_answer(output: &[u8]) -> Result<Assessment, String> {
    serde_json::from_slice(output).map_err(|_| "The test did not finish.".into())
}

fn gotify_job(config: &Config, url: &str, token: Option<String>) -> Result<Job, String> {
    let url = normalise_gotify(url)?;
    if url.is_empty() {
        return Err("Enter the Gotify URL.".into());
    }
    // A saved token goes only to the server it was saved for.
    let saved = (url == config.gotify_url && !config.gotify_token.is_empty())
        .then(|| config.gotify_token.clone());
    let token = checked_token(token)?
        .or(saved)
        .ok_or("Enter the Gotify application token.")?;
    Ok(Job::Gotify { url, token })
}

/// The one-off unit's side: reads its job, does it, and writes any answer to
/// standard output.
pub fn run_test() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .take(MAX_JOB)
        .read_to_string(&mut input)
        .map_err(|err| err.to_string())?;
    let job: Job = serde_json::from_str(&input).map_err(|err| err.to_string())?;
    let files = Files::locate()?;
    let answer = tauri::async_runtime::block_on(async {
        match job {
            Job::Gotify { url, token } => {
                let client = gotify::client()?;
                let gotify = Gotify { url, token };
                gotify::send(&client, &gotify, &gotify::test_payload())
                    .await
                    .map(|()| None)
            }
            Job::Ai(ai) => assess::test(&ai, &files).await.map(Some),
            Job::Past {
                incident,
                ai,
                texts,
            } => past::again(files, &incident, ai, texts).await.map(Some),
        }
    })?;
    if let Some(answer) = answer {
        println!(
            "{}",
            serde_json::to_string(&answer).map_err(|err| err.to_string())?
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::{Provider, store::TestDir};

    const PACKAGE: &str = include_str!("../../security-agent/ruru-security-agent.service");

    fn input() -> SecurityInput {
        SecurityInput {
            enabled: true,
            analysis: None,
            cameras: vec!["yard".into()],
            alerts: true,
            detections: false,
            gotify_url: "https://gotify.local/".into(),
            gotify_token: Some("token".into()),
            link_address: "http://wall.local:8790/".into(),
            ai: AiInput {
                provider: Provider::OpenAi,
                model: "eyes-1".into(),
                url: String::new(),
                key: Some("key".into()),
            },
            instructions: assess::INSTRUCTIONS.into(),
            normal: "A cat.".into(),
        }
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
    fn a_saved_token_is_kept_only_for_its_own_server() {
        let mut config = Config::default();
        apply(&mut config, input()).unwrap();
        assert_eq!(config.gotify_url, "https://gotify.local");
        assert_eq!(config.link_address, "http://wall.local:8790");
        let again = SecurityInput {
            gotify_token: None,
            ..input()
        };
        apply(&mut config, again).unwrap();
        assert_eq!(config.gotify_token, "token");
        assert_eq!(
            gotify_job(&config, "https://gotify.local", None).unwrap(),
            Job::Gotify {
                url: "https://gotify.local".into(),
                token: "token".into(),
            }
        );
        assert!(gotify_job(&config, "https://other.local", None).is_err());
        let moved = SecurityInput {
            gotify_url: "https://other.local".into(),
            gotify_token: None,
            ..input()
        };
        assert!(apply(&mut config, moved).is_err());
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
                gotify_token: Some("a\nb".into()),
                ..input()
            })
            .contains("token")
        );
        assert!(
            refused(SecurityInput {
                gotify_url: "gotify".into(),
                ..input()
            })
            .contains("Gotify URL")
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
        settings.mqtt.enabled = false;
        follow(&files, &settings).unwrap();
        assert!(files.config().unwrap().connection.is_none());
    }
}
