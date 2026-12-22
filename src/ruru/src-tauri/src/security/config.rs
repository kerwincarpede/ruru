//! The agent's own settings, in owner-only files apart from `settings.json`
//! because they hold a broker password and a Gotify token. The wall writes
//! them; the agent follows changes while it runs.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{
    ai::Ai,
    assess::{self, Texts},
    incident::Response,
    live::Live,
    mail::Mail,
    report,
    store::private_dir,
};
use crate::{
    host_controls::{app_config_dir, write_private},
    mqtt::client::Broker,
};

const SETTINGS: &str = "agent.json";
const CONTROLS: &str = "controls.json";
/// What **Analyse recent events** in Settings asks of the agent.
const RECENT: &str = "recent.json";
/// What the owner answered in a browser, for the agent to take in.
const RESPONSES: &str = "responses.json";
/// What the agent is doing, for a browser that follows it.
const LIVE: &str = "live.json";
/// While this file exists the service starts at sign-in.
const ACTIVE: &str = "active";

/// Home Assistant's name for every enabled camera.
pub const ALL_CAMERAS: &str = "All cameras";
/// What comes before a group's name in **Cameras to analyse**.
pub const GROUP: &str = "Group: ";
/// The most minutes a request may look back.
pub const MAX_MINUTES: u8 = 60;

/// The saved Home Assistant connection, copied so the agent never waits for
/// a locked keychain.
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

    /// Whether Home Assistant would see `other` as the same device.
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

/// What the owner chose in Settings › Security agent.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    /// `None` while **Connect to Home Assistant** is off.
    pub connection: Option<Connection>,
    pub frigate_url: Option<String>,
    /// The cameras whose reviews open incidents. Empty for every camera.
    pub cameras: Vec<String>,
    pub alerts: bool,
    pub detections: bool,
    pub gotify_url: String,
    pub gotify_token: String,
    /// Where phones reach the stills, such as `http://192.168.1.10:8790`.
    /// Empty to serve none.
    pub link_address: String,
    /// Where a browser opens Ruru, such as `https://ruru.example.net`. Empty
    /// while remote access is off.
    pub remote_address: String,
    pub ai: Ai,
    /// The owner's **Live assessment instructions**. `None` for Ruru's own, so
    /// better ones arrive with an update.
    pub instructions: Option<String>,
    /// **What is normal at home**, in the same way.
    pub normal: Option<String>,
    pub reports: Reports,
}

/// How reports are written, where they go and how long they stay.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Reports {
    /// `None` for the AI that assesses incidents live.
    pub ai: Option<Ai>,
    /// The owner's **Report instructions**, `None` for Ruru's own.
    pub instructions: Option<String>,
    pub gotify: bool,
    pub home_assistant: bool,
    pub email: bool,
    pub mail: Mail,
    /// How long incidents and reports are kept.
    pub keep_days: u16,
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
        }
    }
}

/// A report asked for in Settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Recent {
    pub target: String,
    pub minutes: u8,
    pub at: u64,
}

/// An answer to an incident, given in a browser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Given {
    pub incident: String,
    pub response: Response,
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
            gotify_url: String::new(),
            gotify_token: String::new(),
            link_address: String::new(),
            remote_address: String::new(),
            ai: Ai::default(),
            instructions: None,
            normal: None,
            reports: Reports::default(),
        }
    }
}

impl Config {
    /// The texts the AI is given.
    pub fn texts(&self) -> Texts {
        let or = |text: &Option<String>, own: &str| text.clone().unwrap_or_else(|| own.into());
        Texts {
            instructions: or(&self.instructions, assess::INSTRUCTIONS),
            normal: or(&self.normal, assess::NORMAL),
        }
    }

    /// The texts the AI that writes reports is given.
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

    pub fn report_ai(&self) -> &Ai {
        self.reports.ai.as_ref().unwrap_or(&self.ai)
    }
}

/// What both Settings and Home Assistant change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Controls {
    /// Frigate's reviews open incidents. Requests work either way.
    pub analysis: bool,
    pub minutes: u8,
    /// [`ALL_CAMERAS`], a group after [`GROUP`], or a camera's name.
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

/// The agent's folder.
#[derive(Clone)]
pub struct Files(PathBuf);

impl Files {
    pub fn locate() -> Result<Self, String> {
        Ok(Self(app_config_dir()?.join("security-agent")))
    }

    #[cfg(test)]
    pub fn at(path: &Path) -> Self {
        Self(path.into())
    }

    pub fn incidents(&self) -> PathBuf {
        self.0.join("incidents")
    }

    /// When the AI was asked in the last hour.
    pub fn usage(&self) -> PathBuf {
        self.0.join("usage.json")
    }

    /// Held while the AI is asked, so there is one question at a time.
    pub fn asking(&self) -> PathBuf {
        self.0.join("asking.lock")
    }

    /// An empty folder for Claude Code to run in. Not created here.
    pub fn claude(&self) -> PathBuf {
        self.0.join("claude")
    }

    pub fn layout(&self) -> PathBuf {
        self.0.join("layout.json")
    }

    /// What the agent is doing now.
    pub fn live(&self) -> PathBuf {
        self.0.join(LIVE)
    }

    /// Where answers wait for the agent.
    pub fn waiting(&self) -> PathBuf {
        self.0.join(RESPONSES)
    }

    /// Only the agent writes it, so it takes no lock.
    pub fn save_live(&self, live: &Live) -> Result<(), String> {
        self.write(LIVE, live)
    }

    /// What the agent is doing now, or nothing when it says nothing.
    pub fn live_now(&self) -> Live {
        read(&self.live()).unwrap_or_default()
    }

    /// Held over every change, so the wall and the agent never overwrite each
    /// other's. Blocks.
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

    /// Whether the agent was ever set up here.
    pub fn exists(&self) -> bool {
        self.0.join(SETTINGS).exists()
    }

    pub fn save_config(&self, config: &Config) -> Result<(), String> {
        self.write(SETTINGS, config)
    }

    pub fn controls(&self) -> Result<Controls, String> {
        read(&self.0.join(CONTROLS))
    }

    /// Changes the shared controls. Takes the lock itself.
    pub fn change_controls(&self, change: impl FnOnce(&mut Controls)) -> Result<Controls, String> {
        let _lock = self.lock()?;
        let mut controls = self.controls().unwrap_or_default();
        change(&mut controls);
        self.write(CONTROLS, &controls)?;
        Ok(controls)
    }

    /// Leaves a request for the agent, which looks every second.
    pub fn ask_recent(&self, recent: &Recent) -> Result<(), String> {
        let _lock = self.lock()?;
        self.write(RECENT, recent)
    }

    /// Takes the request Settings left, if any.
    pub fn take_recent(&self) -> Option<Recent> {
        let path = self.0.join(RECENT);
        let bytes = fs::read(&path).ok()?;
        fs::remove_file(&path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Leaves the owner's answer for the agent.
    pub fn leave_response(&self, given: Given) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut waiting = self.responses();
        waiting.push(given);
        self.write(RESPONSES, &waiting)
    }

    /// The answers the agent has yet to take in, oldest first.
    pub fn responses(&self) -> Vec<Given> {
        read(&self.0.join(RESPONSES)).unwrap_or_default()
    }

    /// Takes the answers left for the agent.
    pub fn take_responses(&self) -> Vec<Given> {
        let path = self.0.join(RESPONSES);
        if !path.exists() {
            return Vec::new();
        }
        let Ok(_lock) = self.lock() else {
            return Vec::new();
        };
        let waiting = self.responses();
        match fs::remove_file(&path) {
            Ok(()) => waiting,
            // They are taken later rather than twice.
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

/// A JSON file, or the default when there is none.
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
    use crate::security::store::TestDir;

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
}
