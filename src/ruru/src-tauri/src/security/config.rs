use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{
    ai::Ai,
    assess::{self, Texts},
    home::{Home, Memory},
    incident::Response,
    live::Live,
    mail::Mail,
    report::{self, Writers},
    review,
    store::private_dir,
};
use crate::{
    host_controls::{app_config_dir, write_private},
    mqtt::client::Broker,
    people::{self, Gotify, Person},
};

const SETTINGS: &str = "agent.json";
const CONTROLS: &str = "controls.json";
const RECENT: &str = "recent.json";
const RESPONSES: &str = "responses.json";
const VIDEOS: &str = "videos.json";
const LIVE: &str = "live.json";
const MEMORY: &str = "alarm.json";
const ACTIVE: &str = "active";

pub const ALL_CAMERAS: &str = "All cameras";
pub const GROUP: &str = "Group: ";
pub const MAX_MINUTES: u8 = 60;
pub const MAX_BEFORE: u8 = 60;
const ASKED_LIFE: u64 = 60;

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Connection {
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub username: String,
    pub password: Option<String>,
    pub device_id: String,
    pub discovery_prefix: String,
    pub frigate_prefix: String,
}

impl Connection {
    pub fn broker(&self) -> Broker {
        Broker {
            host: self.host.clone(),
            port: self.port,
            tls: self.tls,
            username: self.username.clone(),
            password: self.password.clone(),
        }
    }

    pub fn same_device(&self, other: &Self) -> bool {
        (
            &self.host,
            self.port,
            &self.device_id,
            &self.discovery_prefix,
        ) == (
            &other.host,
            other.port,
            &other.device_id,
            &other.discovery_prefix,
        )
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    pub connection: Option<Connection>,
    pub frigate_url: Option<String>,
    pub cameras: Vec<String>,
    pub alerts: bool,
    pub detections: bool,
    pub before: u8,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub gotify_url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub gotify_token: String,
    pub link_address: String,
    pub remote_address: String,
    pub link_key: String,
    pub ai: Ai,
    pub instructions: Option<String>,
    pub normal: Option<String>,
    pub reports: Reports,
    pub home: Home,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Reports {
    pub ai: Option<Ai>,
    pub instructions: Option<String>,
    pub gotify: bool,
    pub home_assistant: bool,
    pub email: bool,
    pub mail: Mail,
    pub keep_days: u16,
    pub reviewer: Option<String>,
}

impl Default for Reports {
    fn default() -> Self {
        Self {
            ai: None,
            instructions: None,
            gotify: true,
            home_assistant: true,
            email: false,
            mail: Mail::default(),
            keep_days: 30,
            reviewer: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Recent {
    pub target: String,
    pub minutes: u8,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Given {
    pub incident: String,
    pub response: Response,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskedVideo {
    pub incident: String,
    pub at: u64,
}

impl AskedVideo {
    pub fn is_fresh(&self, now: u64) -> bool {
        now < self.at + ASKED_LIFE
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            connection: None,
            frigate_url: None,
            cameras: Vec::new(),
            alerts: true,
            detections: false,
            before: 5,
            gotify_url: String::new(),
            gotify_token: String::new(),
            link_address: String::new(),
            remote_address: String::new(),
            link_key: String::new(),
            ai: Ai::default(),
            instructions: None,
            normal: None,
            reports: Reports::default(),
            home: Home::default(),
        }
    }
}

impl Config {
    pub fn texts(&self) -> Texts {
        let or = |text: &Option<String>, own: &str| text.clone().unwrap_or_else(|| own.into());
        Texts {
            instructions: or(&self.instructions, assess::INSTRUCTIONS),
            normal: or(&self.normal, assess::NORMAL),
        }
    }

    pub fn report_texts(&self) -> Texts {
        Texts {
            instructions: self
                .reports
                .instructions
                .clone()
                .unwrap_or_else(|| report::INSTRUCTIONS.into()),
            ..self.texts()
        }
    }

    pub fn old_gotify(&self) -> Option<Gotify> {
        (!self.gotify_url.is_empty() && !self.gotify_token.is_empty()).then(|| Gotify {
            url: self.gotify_url.clone(),
            token: self.gotify_token.clone(),
        })
    }

    pub fn report_ai(&self) -> &Ai {
        self.reports.ai.as_ref().unwrap_or(&self.ai)
    }

    pub fn reviewer(&self) -> Option<Ai> {
        let ai = self.report_ai();
        let model = self
            .reports
            .reviewer
            .as_deref()
            .unwrap_or_else(|| review::default_model(ai.provider));
        (ai.chosen() && !model.is_empty()).then(|| Ai {
            model: model.into(),
            ..ai.clone()
        })
    }

    pub fn writers(&self) -> Writers {
        Writers {
            ai: self.report_ai().clone(),
            reviewer: self.reviewer(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Controls {
    pub analysis: bool,
    pub minutes: u8,
    pub target: String,
}

impl Default for Controls {
    fn default() -> Self {
        Self {
            analysis: true,
            minutes: 10,
            target: ALL_CAMERAS.into(),
        }
    }
}

#[derive(Clone)]
pub struct Files(PathBuf, PathBuf);

impl Files {
    pub fn locate() -> Result<Self, String> {
        let folder = app_config_dir()?;
        Ok(Self(
            folder.join("security-agent"),
            folder.join(people::FILE),
        ))
    }

    #[cfg(test)]
    pub fn at(path: &Path) -> Self {
        Self(path.into(), path.join(people::FILE))
    }

    pub fn people(&self, config: &Config) -> Result<Vec<Person>, String> {
        let saved = people::read(&self.1)?;
        Ok(saved.unwrap_or_else(|| vec![people::owner(config.old_gotify())]))
    }

    pub fn incidents(&self) -> PathBuf {
        self.0.join("incidents")
    }

    pub fn usage(&self) -> PathBuf {
        self.0.join("usage.json")
    }

    pub fn alarm_usage(&self) -> PathBuf {
        self.0.join("alarm-usage.json")
    }

    pub fn memory(&self) -> Memory {
        read(&self.0.join(MEMORY)).unwrap_or_default()
    }

    pub fn save_memory(&self, memory: &Memory) -> Result<(), String> {
        self.write(MEMORY, memory)
    }

    pub fn asking(&self) -> PathBuf {
        self.0.join("asking.lock")
    }

    pub fn claude(&self) -> PathBuf {
        self.0.join("claude")
    }

    pub fn layout(&self) -> PathBuf {
        self.0.join("layout.json")
    }

    pub fn live(&self) -> PathBuf {
        self.0.join(LIVE)
    }

    pub fn waiting(&self) -> PathBuf {
        self.0.join(RESPONSES)
    }

    pub fn save_live(&self, live: &Live) -> Result<(), String> {
        self.write(LIVE, live)
    }

    pub fn live_now(&self) -> Live {
        read(&self.live()).unwrap_or_default()
    }

    pub fn lock(&self) -> Result<fs::File, String> {
        let open = || -> io::Result<fs::File> {
            private_dir(&self.0)?;
            let file = fs::File::create(self.0.join("change.lock"))?;
            file.lock()?;
            Ok(file)
        };
        open().map_err(|err| format!("Could not lock the security agent's settings: {err}"))
    }

    pub fn config(&self) -> Result<Config, String> {
        read(&self.0.join(SETTINGS))
    }

    pub fn exists(&self) -> bool {
        self.0.join(SETTINGS).exists()
    }

    pub fn save_config(&self, config: &Config) -> Result<(), String> {
        self.write(SETTINGS, config)
    }

    pub fn controls(&self) -> Result<Controls, String> {
        read(&self.0.join(CONTROLS))
    }

    pub fn change_controls(&self, change: impl FnOnce(&mut Controls)) -> Result<Controls, String> {
        let _lock = self.lock()?;
        let mut controls = self.controls().unwrap_or_default();
        change(&mut controls);
        self.write(CONTROLS, &controls)?;
        Ok(controls)
    }

    pub fn ask_recent(&self, recent: &Recent) -> Result<(), String> {
        let _lock = self.lock()?;
        self.write(RECENT, recent)
    }

    pub fn take_recent(&self) -> Option<Recent> {
        let path = self.0.join(RECENT);
        let bytes = fs::read(&path).ok()?;
        fs::remove_file(&path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    pub fn leave_response(&self, given: Given) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut waiting = self.responses();
        waiting.push(given);
        self.write(RESPONSES, &waiting)
    }

    pub fn responses(&self) -> Vec<Given> {
        read(&self.0.join(RESPONSES)).unwrap_or_default()
    }

    pub fn take_responses(&self) -> Vec<Given> {
        self.take(RESPONSES)
    }

    pub fn ask_video(&self, asked: AskedVideo) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut waiting = self.videos();
        waiting.push(asked);
        self.write(VIDEOS, &waiting)
    }

    pub fn videos(&self) -> Vec<AskedVideo> {
        read(&self.0.join(VIDEOS)).unwrap_or_default()
    }

    pub fn take_videos(&self) -> Vec<AskedVideo> {
        self.take(VIDEOS)
    }

    fn take<T: DeserializeOwned>(&self, name: &str) -> Vec<T> {
        let path = self.0.join(name);
        if !path.exists() {
            return Vec::new();
        }
        let Ok(_lock) = self.lock() else {
            return Vec::new();
        };
        let waiting = read(&path).unwrap_or_default();
        match fs::remove_file(&path) {
            Ok(()) => waiting,
            Err(_) => Vec::new(),
        }
    }

    pub fn set_active(&self, active: bool) -> Result<(), String> {
        let path = self.0.join(ACTIVE);
        let result = if active {
            fs::write(&path, b"")
        } else {
            match fs::remove_file(&path) {
                Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
                other => other,
            }
        };
        result.map_err(|err| err.to_string())
    }

    pub fn active(&self) -> bool {
        self.0.join(ACTIVE).exists()
    }

    fn write(&self, name: &str, value: &impl Serialize) -> Result<(), String> {
        private_dir(&self.0)
            .and_then(|()| write_private(&self.0.join(name), &serde_json::to_vec(value)?))
            .map_err(|err| format!("The security agent's settings could not be saved: {err}"))
    }
}

fn read<T: DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|err| format!("{} is not valid: {err}", path.display())),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        Err(err) => Err(format!("{} could not be read: {err}", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::security::{Provider, store::TestDir};

    #[test]
    fn settings_are_saved_for_the_owner_only_and_default_to_alerts() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0.join("security-agent"));
        assert!(!files.exists());
        let mut config = files.config().unwrap();
        assert!(!config.enabled && config.alerts && !config.detections);
        config.gotify_token = "secret".into();
        files.save_config(&config).unwrap();
        assert!(files.config().unwrap() == config);
        let mode = fs::metadata(dir.0.join("security-agent/agent.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn controls_change_one_at_a_time() {
        let dir = TestDir::new();
        let files = Files::at(&dir.0);
        assert_eq!(files.controls().unwrap(), Controls::default());
        files.change_controls(|c| c.analysis = false).unwrap();
        files.change_controls(|c| c.minutes = 5).unwrap();
        let controls = files.controls().unwrap();
        assert!(!controls.analysis);
        assert_eq!(controls.minutes, 5);
        files.set_active(true).unwrap();
        assert!(files.active());
        files.set_active(false).unwrap();
        files.set_active(false).unwrap();
        assert!(!files.active());
    }

    #[test]
    fn claude_code_reports_are_reviewed_unless_turned_off() {
        let mut config = Config::default();
        assert!(config.reviewer().is_none());
        config.ai = Ai {
            provider: Provider::ClaudeCode,
            model: "claude-sonnet-5-6".into(),
            ..Ai::default()
        };
        let model = |config: &Config| config.reviewer().map(|ai| ai.model);
        assert_eq!(model(&config).as_deref(), Some("claude-opus-5-6"));
        config.reports.reviewer = Some(String::new());
        assert_eq!(model(&config), None);
        config.reports.reviewer = None;
        config.reports.ai = Some(Ai {
            provider: Provider::Ollama,
            model: "eyes-1".into(),
            url: "http://ollama".into(),
            key: String::new(),
        });
        assert_eq!(model(&config), None);
        config.reports.reviewer = Some("eyes-2".into());
        let reviewer = config.reviewer().unwrap();
        assert_eq!(
            (reviewer.model.as_str(), reviewer.url.as_str()),
            ("eyes-2", "http://ollama")
        );
    }
}
