use std::{
    collections::BTreeMap,
    fmt, fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State, WebviewWindow};

pub const SETTINGS_FILE: &str = "settings.json";
const OLD_FILE: &str = "settings-old";

const NOT_SAVED: &str =
    "Ruru can’t read its settings file, so nothing was saved. Close Settings to see what to do.";

pub const MAX_TILES: usize = 256;
pub const MAX_TILE_SPAN: u32 = 48;
pub const MAX_TILE_OFFSET: u32 = 10_000;
const MAX_CAMERA_NAME: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StreamChoice {
    Main,
    Sub,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TilePlacement {
    pub camera: String,
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stream: Option<StreamChoice>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SavedLayout {
    pub tiles: Vec<TilePlacement>,
    pub hidden: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WallOptions {
    pub lock_ratio: bool,
    pub fit_to_window: bool,
    pub main_when_enlarged: bool,
    pub stream_info: bool,
    pub activity: bool,
    #[serde(deserialize_with = "lenient")]
    pub activity_style: ActivityStyle,
    pub dynamic_wall: bool,
}

pub const MAX_HERO_SLOTS: usize = 2;
pub const MAX_IGNORED_OBJECTS: usize = 64;
const MAX_OBJECT_LABEL: usize = 64;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DynamicWall {
    pub hero_slots: Vec<String>,
    pub priority_cameras: Vec<String>,
    pub ignored_objects: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActivityStyle {
    #[default]
    Ring,
    Outline,
    Corners,
    Strip,
    Caption,
}

impl Default for WallOptions {
    fn default() -> Self {
        Self {
            lock_ratio: true,
            fit_to_window: true,
            main_when_enlarged: true,
            stream_info: false,
            activity: true,
            activity_style: ActivityStyle::Ring,
            dynamic_wall: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Edge,
}

fn lenient<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned + Default,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PasswordStorage {
    #[default]
    None,
    Keychain,
    File,
}

pub const DEFAULT_MQTT_PORT: u16 = 1883;
pub const DEFAULT_DISCOVERY_PREFIX: &str = "homeassistant";
pub const DEFAULT_FRIGATE_PREFIX: &str = "frigate";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MqttSettings {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub username: String,
    pub discovery_prefix: String,
    pub frigate_prefix: String,
    pub device_id: String,
    #[serde(deserialize_with = "lenient")]
    pub password_storage: PasswordStorage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

impl Default for MqttSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            host: String::new(),
            port: DEFAULT_MQTT_PORT,
            tls: false,
            username: String::new(),
            discovery_prefix: DEFAULT_DISCOVERY_PREFIX.into(),
            frigate_prefix: DEFAULT_FRIGATE_PREFIX.into(),
            device_id: String::new(),
            password_storage: PasswordStorage::None,
            password: None,
        }
    }
}

pub fn new_device_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    hasher.write_u128(now.as_nanos());
    hasher.write_u32(std::process::id());
    format!("{:012x}", hasher.finish() & 0xffff_ffff_ffff)
}

pub const DEFAULT_REMOTE_PORT: u16 = 8791;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteSettings {
    pub enabled: bool,
    pub address: String,
    pub port: u16,
    pub proxy: String,
    pub password_hash: String,
}

impl Default for RemoteSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            address: String::new(),
            port: DEFAULT_REMOTE_PORT,
            proxy: "127.0.0.1".into(),
            password_hash: String::new(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub frigate_url: Option<String>,
    pub full_screen: bool,
    pub wall: WallOptions,
    #[serde(deserialize_with = "lenient")]
    pub update_channel: UpdateChannel,
    pub mqtt: MqttSettings,
    pub auto_update: bool,
    pub layouts: BTreeMap<String, SavedLayout>,
    pub dynamic_walls: BTreeMap<String, DynamicWall>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteSettings>,
}

impl Settings {
    pub fn for_page(&self) -> Settings {
        let mut settings = self.clone();
        settings.mqtt.password = None;
        settings.remote = None;
        settings
    }
}

#[derive(Debug)]
pub enum SettingsError {
    Io(io::Error),
    Parse(serde_json::Error),
    Invalid(String),
    Unreadable,
}

impl fmt::Display for SettingsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(err) => write!(f, "The settings could not be saved: {err}"),
            Self::Parse(err) => write!(f, "The settings file is not valid: {err}"),
            Self::Invalid(message) => f.write_str(message),
            Self::Unreadable => f.write_str(NOT_SAVED),
        }
    }
}

impl std::error::Error for SettingsError {}

impl From<io::Error> for SettingsError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<serde_json::Error> for SettingsError {
    fn from(err: serde_json::Error) -> Self {
        Self::Parse(err)
    }
}

pub fn normalise_frigate_url(input: &str) -> Result<String, SettingsError> {
    let invalid =
        || SettingsError::Invalid("Enter a Frigate URL starting with http:// or https://.".into());
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(invalid());
    }
    let mut url = url::Url::parse(trimmed).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) {
        return Err(invalid());
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.as_str().trim_end_matches('/').to_string())
}

pub fn valid_camera_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= MAX_CAMERA_NAME
}

pub fn validate_layout(layout: &SavedLayout) -> Result<(), SettingsError> {
    if layout.tiles.len() > MAX_TILES || layout.hidden.len() > MAX_TILES {
        return Err(SettingsError::Invalid(format!(
            "A layout can hold at most {MAX_TILES} cameras."
        )));
    }
    let bad_name = |name: &str| !valid_camera_name(name);
    if layout.hidden.iter().any(|name| bad_name(name)) {
        return Err(SettingsError::Invalid(
            "The layout names a camera that is not valid.".into(),
        ));
    }
    for tile in &layout.tiles {
        if bad_name(&tile.camera) {
            return Err(SettingsError::Invalid(
                "The layout names a camera that is not valid.".into(),
            ));
        }
        let span = 1..=MAX_TILE_SPAN;
        if !span.contains(&tile.w)
            || !span.contains(&tile.h)
            || tile.x > MAX_TILE_OFFSET
            || tile.y > MAX_TILE_OFFSET
        {
            return Err(SettingsError::Invalid(format!(
                "The tile for {} is outside the wall.",
                tile.camera
            )));
        }
    }
    Ok(())
}

pub fn validate_dynamic_wall(dynamic: &DynamicWall) -> Result<(), SettingsError> {
    let slots = &dynamic.hero_slots;
    if slots.len() > MAX_HERO_SLOTS || (slots.len() == 2 && slots[0] == slots[1]) {
        return Err(SettingsError::Invalid(
            "Pick two different cameras for the hero slots.".into(),
        ));
    }
    if dynamic.priority_cameras.len() > MAX_TILES {
        return Err(SettingsError::Invalid(format!(
            "A wall can have at most {MAX_TILES} priority cameras."
        )));
    }
    if slots
        .iter()
        .chain(&dynamic.priority_cameras)
        .any(|name| !valid_camera_name(name))
    {
        return Err(SettingsError::Invalid(
            "The Dynamic wall names a camera that is not valid.".into(),
        ));
    }
    if dynamic.ignored_objects.len() > MAX_IGNORED_OBJECTS {
        return Err(SettingsError::Invalid(format!(
            "A wall can leave out at most {MAX_IGNORED_OBJECTS} kinds of object."
        )));
    }
    if dynamic
        .ignored_objects
        .iter()
        .any(|label| label.trim().is_empty() || label.len() > MAX_OBJECT_LABEL)
    {
        return Err(SettingsError::Invalid(
            "The Dynamic wall names an object that is not valid.".into(),
        ));
    }
    Ok(())
}

pub fn load(path: &Path) -> Result<Settings, SettingsError> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Settings::default()),
        Err(err) => return Err(err.into()),
    };
    Ok(serde_json::from_str(&text)?)
}

pub fn save(path: &Path, settings: &Settings) -> Result<(), SettingsError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut json = serde_json::to_string_pretty(settings)?;
    json.push('\n');
    crate::remote::replace_private(path, &json)?;
    Ok(())
}

fn set_aside(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    let mut old = path.with_file_name(format!("{OLD_FILE}.json"));
    let mut number = 2;
    while old.symlink_metadata().is_ok() {
        old = path.with_file_name(format!("{OLD_FILE}-{number}.json"));
        number += 1;
    }
    fs::rename(path, old)
}

#[derive(Debug, Default)]
pub struct SettingsStore {
    path: Option<PathBuf>,
    current: Settings,
    unreadable: Option<String>,
}

impl SettingsStore {
    pub fn open(path: Option<PathBuf>) -> Self {
        let loaded = path.as_deref().map(|path| {
            load(path).map_err(|err| match err {
                SettingsError::Io(err) => format!("{} could not be read: {err}", path.display()),
                SettingsError::Parse(err) => format!("{} is not valid: {err}", path.display()),
                err => err.to_string(),
            })
        });
        let (current, unreadable) = match loaded {
            Some(Ok(settings)) => (settings, None),
            Some(Err(problem)) => {
                eprintln!("Ruru: {problem}");
                (Settings::default(), Some(problem))
            }
            None => (Settings::default(), None),
        };
        Self {
            path,
            current,
            unreadable,
        }
    }

    pub fn unreadable(&self) -> Option<&str> {
        self.unreadable.as_deref()
    }

    pub fn read(&self) -> Result<&Settings, SettingsError> {
        match self.unreadable {
            Some(_) => Err(SettingsError::Unreadable),
            None => Ok(&self.current),
        }
    }

    pub fn start_over(&mut self) -> Result<&Settings, SettingsError> {
        if let (Some(_), Some(path)) = (&self.unreadable, &self.path) {
            match set_aside(path) {
                Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err.into()),
                _ => self.unreadable = None,
            }
        }
        Ok(&self.current)
    }

    pub fn current(&self) -> &Settings {
        &self.current
    }

    fn update(&mut self, change: impl FnOnce(&mut Settings)) -> Result<&Settings, SettingsError> {
        let mut next = self.read()?.clone();
        change(&mut next);
        if let Some(path) = &self.path {
            save(path, &next)?;
        }
        self.current = next;
        Ok(&self.current)
    }

    pub fn set_frigate_url(&mut self, input: &str) -> Result<&Settings, SettingsError> {
        let url = normalise_frigate_url(input)?;
        self.update(|settings| settings.frigate_url = Some(url))
    }

    pub fn set_full_screen(&mut self, full_screen: bool) -> Result<&Settings, SettingsError> {
        if self.unreadable.is_some() {
            self.current.full_screen = full_screen;
            return Ok(&self.current);
        }
        self.update(|settings| settings.full_screen = full_screen)
    }

    pub fn follow_full_screen(&mut self, full_screen: bool) -> Result<bool, SettingsError> {
        if self.current.full_screen == full_screen {
            return Ok(false);
        }
        self.set_full_screen(full_screen)?;
        Ok(true)
    }

    pub fn set_wall_options(&mut self, wall: WallOptions) -> Result<&Settings, SettingsError> {
        self.update(|settings| settings.wall = wall)
    }

    pub fn set_update_channel(
        &mut self,
        channel: UpdateChannel,
    ) -> Result<&Settings, SettingsError> {
        self.update(|settings| settings.update_channel = channel)
    }

    pub fn set_mqtt(&mut self, mut mqtt: MqttSettings) -> Result<&Settings, SettingsError> {
        mqtt.device_id = match self.current.mqtt.device_id.as_str() {
            "" if mqtt.device_id.is_empty() => new_device_id(),
            "" => mqtt.device_id,
            saved => saved.to_string(),
        };
        self.update(|settings| settings.mqtt = mqtt)
    }

    pub fn set_remote(&mut self, remote: RemoteSettings) -> Result<&Settings, SettingsError> {
        self.update(|settings| settings.remote = Some(remote))
    }

    pub fn set_auto_update(&mut self, auto_update: bool) -> Result<&Settings, SettingsError> {
        self.update(|settings| settings.auto_update = auto_update)
    }

    pub fn set_dynamic_wall(
        &mut self,
        wall: WallOptions,
        server: Option<&str>,
        dynamic: DynamicWall,
    ) -> Result<&Settings, SettingsError> {
        let server = server.map(normalise_frigate_url).transpose()?;
        validate_dynamic_wall(&dynamic)?;
        self.update(|settings| {
            settings.wall = wall;
            if let Some(server) = server {
                settings.dynamic_walls.insert(server, dynamic);
            }
        })
    }

    pub fn set_layout(
        &mut self,
        server: &str,
        layout: SavedLayout,
    ) -> Result<&Settings, SettingsError> {
        let server = normalise_frigate_url(server)?;
        validate_layout(&layout)?;
        self.update(|settings| {
            settings.layouts.insert(server, layout);
        })
    }

    pub fn replace_layout(
        &mut self,
        server: &str,
        before: Option<&SavedLayout>,
        layout: SavedLayout,
    ) -> Result<bool, SettingsError> {
        let server = normalise_frigate_url(server)?;
        if self.current.frigate_url.as_ref() != Some(&server) {
            return Err(SettingsError::Invalid(
                "The wall now shows another Frigate server. Open this page again.".into(),
            ));
        }
        if self.current.layouts.get(&server) != before {
            return Ok(false);
        }
        self.set_layout(&server, layout)?;
        Ok(true)
    }
}

pub type SharedSettings = Mutex<SettingsStore>;

pub fn manage(app: &tauri::App) -> bool {
    let path = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(SETTINGS_FILE));
    let store = SettingsStore::open(path);
    let full_screen = store.current().full_screen;
    app.manage(Mutex::new(store));
    full_screen
}

pub const FULL_SCREEN_EVENT: &str = "full-screen-changed";

pub fn track_full_screen(window: &WebviewWindow) {
    let tracked = window.clone();
    window.on_window_event(move |event| {
        if !matches!(event, tauri::WindowEvent::Resized(_)) {
            return;
        }
        let Ok(full_screen) = tracked.is_fullscreen() else {
            return;
        };
        let state = tracked.state::<SharedSettings>();
        let changed = lock(&state).follow_full_screen(full_screen);
        if let Ok(true) = changed {
            let _ = tracked.emit(FULL_SCREEN_EVENT, full_screen);
        }
    });
}

pub(crate) fn lock(state: &SharedSettings) -> std::sync::MutexGuard<'_, SettingsStore> {
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
pub fn get_settings(state: State<'_, SharedSettings>) -> Result<Settings, String> {
    let store = lock(&state);
    match store.unreadable() {
        Some(problem) => Err(problem.into()),
        None => Ok(store.current().for_page()),
    }
}

#[tauri::command]
pub async fn start_over_settings(state: State<'_, SharedSettings>) -> Result<Settings, String> {
    lock(&state)
        .start_over()
        .map(Settings::for_page)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn save_frigate_url(
    state: State<'_, SharedSettings>,
    url: String,
) -> Result<Settings, String> {
    let saved = lock(&state)
        .set_frigate_url(&url)
        .cloned()
        .map_err(|err| err.to_string())?;
    let page = saved.for_page();
    crate::security::follow_frigate(saved.frigate_url).await;
    Ok(page)
}

#[tauri::command]
pub async fn set_full_screen(
    window: WebviewWindow,
    state: State<'_, SharedSettings>,
    full_screen: bool,
) -> Result<(), String> {
    window
        .set_fullscreen(full_screen)
        .map_err(|err| format!("Full screen could not be changed: {err}"))?;
    lock(&state)
        .set_full_screen(full_screen)
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn save_layout(
    state: State<'_, SharedSettings>,
    server: String,
    layout: SavedLayout,
) -> Result<(), String> {
    lock(&state)
        .set_layout(&server, layout)
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn save_wall_options(
    state: State<'_, SharedSettings>,
    options: WallOptions,
) -> Result<(), String> {
    lock(&state)
        .set_wall_options(options)
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn save_dynamic_wall(
    state: State<'_, SharedSettings>,
    options: WallOptions,
    server: Option<String>,
    dynamic: DynamicWall,
) -> Result<Settings, String> {
    lock(&state)
        .set_dynamic_wall(options, server.as_deref(), dynamic)
        .map(Settings::for_page)
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn set_update_channel(
    state: State<'_, SharedSettings>,
    channel: UpdateChannel,
) -> Result<Settings, String> {
    lock(&state)
        .set_update_channel(channel)
        .map(Settings::for_page)
        .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!(
                "ruru-settings-{name}-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self) -> PathBuf {
            self.0.join("config").join(SETTINGS_FILE)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn tile(camera: &str, x: u32, y: u32, w: u32, h: u32) -> TilePlacement {
        TilePlacement {
            camera: camera.into(),
            x,
            y,
            w,
            h,
            stream: None,
        }
    }

    #[test]
    fn following_full_screen_saves_only_a_change() {
        let mut store = SettingsStore::open(None);
        assert!(!store.follow_full_screen(false).unwrap());
        assert!(store.follow_full_screen(true).unwrap());
        assert!(store.current().full_screen);
        assert!(!store.follow_full_screen(true).unwrap());
        assert!(store.follow_full_screen(false).unwrap());
        assert!(!store.current().full_screen);
    }

    #[test]
    fn urls_are_normalised_to_one_form() {
        for (input, expected) in [
            (
                "  https://frigate.example.net/  ",
                "https://frigate.example.net",
            ),
            ("http://10.0.0.5:5000", "http://10.0.0.5:5000"),
            ("HTTP://Frigate.Local:5000//", "http://frigate.local:5000"),
            ("https://host/frigate/?a=1#top", "https://host/frigate"),
        ] {
            assert_eq!(normalise_frigate_url(input).unwrap(), expected, "{input}");
        }
    }

    #[test]
    fn urls_without_http_or_a_host_are_refused() {
        for input in [
            "",
            "   ",
            "frigate.local",
            "ftp://host",
            "file:///etc",
            "http://",
        ] {
            let err = normalise_frigate_url(input).unwrap_err();
            assert_eq!(
                err.to_string(),
                "Enter a Frigate URL starting with http:// or https://.",
                "{input}"
            );
        }
    }

    #[test]
    fn a_missing_file_gives_the_defaults() {
        let dir = TempDir::new("missing");
        assert_eq!(load(&dir.file()).unwrap(), Settings::default());
    }

    #[test]
    fn missing_keys_default_and_unknown_keys_are_ignored() {
        let dir = TempDir::new("lenient");
        fs::create_dir_all(dir.file().parent().unwrap()).unwrap();
        fs::write(
            dir.file(),
            r#"{"frigateUrl": "http://a", "somethingNew": 1, "layouts": {"http://a": {"hidden": ["x"]}}}"#,
        )
        .unwrap();
        let settings = load(&dir.file()).unwrap();
        assert_eq!(settings.frigate_url.as_deref(), Some("http://a"));
        assert!(!settings.full_screen);
        assert_eq!(settings.wall, WallOptions::default());
        assert_eq!(settings.layouts["http://a"].hidden, vec!["x".to_string()]);
        assert!(settings.layouts["http://a"].tiles.is_empty());
    }

    #[test]
    fn wall_options_default_to_locked_and_fitted_with_activity_without_stream_info() {
        let defaults = WallOptions::default();
        assert!(defaults.lock_ratio && defaults.fit_to_window && !defaults.stream_info);
        assert!(defaults.activity);
        assert_eq!(Settings::default().wall, defaults);
        let partial: Settings =
            serde_json::from_str(r#"{"wall": {"streamInfo": true, "lockRatio": false}}"#).unwrap();
        assert_eq!(
            partial.wall,
            WallOptions {
                lock_ratio: false,
                fit_to_window: true,
                main_when_enlarged: true,
                stream_info: true,
                activity: true,
                activity_style: ActivityStyle::Ring,
                dynamic_wall: false,
            }
        );
    }

    #[test]
    fn wall_options_are_saved_and_load_again() {
        let dir = TempDir::new("wall-options");
        let mut store = SettingsStore::open(Some(dir.file()));
        let wall = WallOptions {
            lock_ratio: false,
            fit_to_window: false,
            main_when_enlarged: false,
            stream_info: true,
            activity: false,
            activity_style: ActivityStyle::Corners,
            dynamic_wall: true,
        };
        assert_eq!(store.set_wall_options(wall).unwrap().wall, wall);
        assert_eq!(SettingsStore::open(Some(dir.file())).current().wall, wall);
    }

    #[test]
    fn an_unknown_activity_style_reads_as_the_ring() {
        for stored in [r#""glow""#, "3", "null"] {
            let settings: Settings = serde_json::from_str(&format!(
                r#"{{"wall": {{"activity": false, "activityStyle": {stored}}}}}"#
            ))
            .unwrap();
            assert_eq!(
                settings.wall.activity_style,
                ActivityStyle::Ring,
                "{stored}"
            );
            assert!(!settings.wall.activity, "{stored}");
        }
        let strip: WallOptions = serde_json::from_str(r#"{"activityStyle": "strip"}"#).unwrap();
        assert_eq!(strip.activity_style, ActivityStyle::Strip);
    }

    #[test]
    fn the_update_channel_is_stable_until_edge_is_saved() {
        assert_eq!(Settings::default().update_channel, UpdateChannel::Stable);
        let dir = TempDir::new("channel");
        let mut store = SettingsStore::open(Some(dir.file()));
        assert_eq!(
            store
                .set_update_channel(UpdateChannel::Edge)
                .unwrap()
                .update_channel,
            UpdateChannel::Edge
        );
        assert_eq!(
            SettingsStore::open(Some(dir.file()))
                .current()
                .update_channel,
            UpdateChannel::Edge
        );
    }

    #[test]
    fn updates_ask_first_until_automatic_updates_are_turned_on() {
        assert!(!Settings::default().auto_update);
        let dir = TempDir::new("auto-update");
        let mut store = SettingsStore::open(Some(dir.file()));
        assert!(store.set_auto_update(true).unwrap().auto_update);
        assert!(SettingsStore::open(Some(dir.file())).current().auto_update);
        assert!(!store.set_auto_update(false).unwrap().auto_update);
        assert!(!SettingsStore::open(Some(dir.file())).current().auto_update);
    }

    #[test]
    fn an_unknown_update_channel_reads_as_stable() {
        for stored in [r#""nightly""#, "3", "null", r#"{"edge": true}"#] {
            let settings: Settings = serde_json::from_str(&format!(
                r#"{{"frigateUrl": "http://a", "updateChannel": {stored}}}"#
            ))
            .unwrap();
            assert_eq!(settings.update_channel, UpdateChannel::Stable, "{stored}");
            assert_eq!(settings.frigate_url.as_deref(), Some("http://a"));
        }
    }

    const UNREADABLE: [&[u8]; 5] = [
        b"{ not json",
        b"",
        br#"{"frigateUrl": "http://a",, "fullScreen": false}"#,
        br#"{"layouts": {"http://a": {"tiles": [{"camera": "front", "x": 0, "y": 0, "w": 1, "h": 1, "stream": "best"}]}}}"#,
        b"{\"frigateUrl\": \"\xff\"}",
    ];

    fn write(dir: &TempDir, text: &[u8]) {
        fs::create_dir_all(dir.file().parent().unwrap()).unwrap();
        fs::write(dir.file(), text).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_never_written_over() {
        for text in UNREADABLE {
            let dir = TempDir::new("unreadable");
            write(&dir, text);
            let mut store = SettingsStore::open(Some(dir.file()));
            assert!(store.unreadable().unwrap().contains("settings.json"));
            assert!(store.read().is_err());
            assert!(store.follow_full_screen(true).unwrap(), "only on screen");
            assert!(store.set_frigate_url("http://b").is_err());
            assert!(store.set_wall_options(WallOptions::default()).is_err());
            assert!(store.set_update_channel(UpdateChannel::Edge).is_err());
            assert!(store.set_auto_update(true).is_err());
            assert!(store.set_mqtt(MqttSettings::default()).is_err());
            assert!(store.set_remote(RemoteSettings::default()).is_err());
            assert!(
                store
                    .set_layout("http://a", SavedLayout::default())
                    .is_err()
            );
            assert!(
                store
                    .set_dynamic_wall(WallOptions::default(), None, DynamicWall::default())
                    .is_err()
            );
            assert_eq!(fs::read(dir.file()).unwrap(), text);
        }
    }

    #[test]
    fn starting_over_keeps_every_old_file_for_this_account_only() {
        let dir = TempDir::new("start-over");
        let old = |name: &str| dir.file().with_file_name(name);
        for (text, kept) in [
            ("{ one", "settings-old.json"),
            ("{ two", "settings-old-2.json"),
        ] {
            write(&dir, text.as_bytes());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dir.file(), fs::Permissions::from_mode(0o644)).unwrap();
            }
            let mut store = SettingsStore::open(Some(dir.file()));
            store.set_full_screen(true).unwrap();
            assert!(store.start_over().unwrap().full_screen);
            assert!(store.unreadable().is_none());
            assert_eq!(fs::read_to_string(old(kept)).unwrap(), text);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = fs::metadata(old(kept)).unwrap().permissions().mode();
                assert_eq!(mode & 0o777, 0o600);
            }
            store.set_frigate_url("http://b").unwrap();
            store.start_over().unwrap();
            let saved = load(&dir.file()).unwrap();
            assert_eq!(saved.frigate_url.as_deref(), Some("http://b"));
        }
        assert_eq!(
            fs::read_to_string(old("settings-old.json")).unwrap(),
            "{ one"
        );
    }

    #[cfg(unix)]
    #[test]
    fn only_this_account_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("private");
        write(&dir, b"{}");
        fs::set_permissions(dir.file(), fs::Permissions::from_mode(0o644)).unwrap();
        let mut store = SettingsStore::open(Some(dir.file()));
        store.set_full_screen(true).unwrap();
        let mode = fs::metadata(dir.file()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn changes_are_saved_and_load_again() {
        let dir = TempDir::new("round-trip");
        let mut store = SettingsStore::open(Some(dir.file()));
        store
            .set_frigate_url(" https://frigate.example.net/ ")
            .unwrap();
        store.set_full_screen(true).unwrap();
        let layout = SavedLayout {
            tiles: vec![tile("front", 0, 0, 4, 3), tile("back", 4, 0, 2, 2)],
            hidden: vec!["garage".into()],
        };
        store
            .set_layout("https://frigate.example.net/", layout.clone())
            .unwrap();

        let reopened = SettingsStore::open(Some(dir.file()));
        let settings = reopened.current();
        assert_eq!(
            settings.frigate_url.as_deref(),
            Some("https://frigate.example.net")
        );
        assert!(settings.full_screen);
        assert_eq!(settings.layouts["https://frigate.example.net"], layout);
        let files = fs::read_dir(dir.file().parent().unwrap()).unwrap();
        assert_eq!(files.count(), 1);
    }

    #[test]
    fn a_layout_arranged_elsewhere_never_replaces_one_it_did_not_start_from() {
        let mut store = SettingsStore::default();
        let layout = |x| SavedLayout {
            tiles: vec![tile("front", x, 0, 4, 4)],
            hidden: Vec::new(),
        };
        store.set_frigate_url("http://a").unwrap();
        assert!(store.replace_layout("http://a/", None, layout(1)).unwrap());
        assert!(!store.replace_layout("http://a", None, layout(2)).unwrap());
        assert_eq!(store.current().layouts["http://a"], layout(1));
        assert!(
            store
                .replace_layout("http://a", Some(&layout(1)), layout(2))
                .unwrap()
        );
        assert_eq!(store.current().layouts["http://a"], layout(2));
        assert!(store.replace_layout("http://b", None, layout(3)).is_err());
        assert!(!store.current().layouts.contains_key("http://b"));
    }

    #[test]
    fn settings_serialise_as_the_page_expects() {
        let mut settings = Settings {
            frigate_url: Some("http://a".into()),
            full_screen: true,
            wall: WallOptions::default(),
            update_channel: UpdateChannel::Edge,
            mqtt: MqttSettings {
                device_id: "0123456789ab".into(),
                password_storage: PasswordStorage::File,
                password: Some("secret".into()),
                ..MqttSettings::default()
            },
            auto_update: true,
            layouts: BTreeMap::new(),
            dynamic_walls: BTreeMap::new(),
            remote: Some(RemoteSettings::default()),
        };
        settings.layouts.insert(
            "http://a".into(),
            SavedLayout {
                tiles: vec![tile("cam", 1, 2, 3, 4)],
                hidden: vec![],
            },
        );
        assert_eq!(
            serde_json::to_value(settings.for_page()).unwrap(),
            serde_json::json!({
                "frigateUrl": "http://a",
                "fullScreen": true,
                "wall": {"lockRatio": true, "fitToWindow": true, "mainWhenEnlarged": true, "streamInfo": false, "activity": true, "activityStyle": "ring", "dynamicWall": false},
                "updateChannel": "edge",
                "autoUpdate": true,
                "mqtt": {
                    "enabled": false,
                    "host": "",
                    "port": 1883,
                    "tls": false,
                    "username": "",
                    "discoveryPrefix": "homeassistant",
                    "frigatePrefix": "frigate",
                    "deviceId": "0123456789ab",
                    "passwordStorage": "file"
                },
                "layouts": {"http://a": {"tiles": [{"camera": "cam", "x": 1, "y": 2, "w": 3, "h": 4}], "hidden": []}},
                "dynamicWalls": {}
            })
        );
        assert_eq!(
            serde_json::to_value(&settings).unwrap()["mqtt"]["password"],
            "secret"
        );
    }

    #[test]
    fn mqtt_is_off_with_home_assistant_and_frigate_prefixes_by_default() {
        let mqtt = Settings::default().mqtt;
        assert!(!mqtt.enabled);
        assert_eq!(mqtt.port, DEFAULT_MQTT_PORT);
        assert_eq!(mqtt.discovery_prefix, "homeassistant");
        assert_eq!(mqtt.frigate_prefix, "frigate");
        assert_eq!(mqtt.password_storage, PasswordStorage::None);
        assert!(mqtt.device_id.is_empty() && mqtt.password.is_none());
        let partial: Settings = serde_json::from_str(
            r#"{"mqtt": {"enabled": true, "host": "ha.local", "passwordStorage": "vault"}}"#,
        )
        .unwrap();
        assert!(partial.mqtt.enabled);
        assert_eq!(partial.mqtt.host, "ha.local");
        assert_eq!(partial.mqtt.port, DEFAULT_MQTT_PORT);
        assert_eq!(partial.mqtt.password_storage, PasswordStorage::None);
    }

    #[test]
    fn mqtt_settings_get_one_device_id_that_is_kept() {
        let dir = TempDir::new("mqtt");
        let mut store = SettingsStore::open(Some(dir.file()));
        let mqtt = MqttSettings {
            enabled: true,
            host: "ha.local".into(),
            ..MqttSettings::default()
        };
        let id = store.set_mqtt(mqtt.clone()).unwrap().mqtt.device_id.clone();
        assert_eq!(id.len(), 12);
        assert!(
            id.chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        );
        let again = MqttSettings {
            device_id: "ffffffffffff".into(),
            ..mqtt
        };
        assert_eq!(store.set_mqtt(again).unwrap().mqtt.device_id, id);
        let reopened = SettingsStore::open(Some(dir.file()));
        assert_eq!(reopened.current().mqtt.device_id, id);
        assert_eq!(reopened.current().mqtt.host, "ha.local");
    }

    #[test]
    fn device_ids_differ() {
        assert_ne!(new_device_id(), new_device_id());
    }

    #[test]
    fn an_invalid_url_or_layout_changes_nothing() {
        let dir = TempDir::new("invalid");
        let mut store = SettingsStore::open(Some(dir.file()));
        assert!(store.set_frigate_url("nope").is_err());
        assert!(
            store
                .set_layout("nope", SavedLayout::default())
                .unwrap_err()
                .to_string()
                .contains("http://")
        );
        let too_wide = SavedLayout {
            tiles: vec![tile("cam", 0, 0, MAX_TILE_SPAN + 1, 1)],
            hidden: vec![],
        };
        assert_eq!(
            store
                .set_layout("http://a", too_wide)
                .unwrap_err()
                .to_string(),
            "The tile for cam is outside the wall."
        );
        assert!(!dir.file().exists());
        assert_eq!(store.current(), &Settings::default());
    }

    #[test]
    fn layouts_are_checked() {
        let ok = SavedLayout {
            tiles: vec![tile("cam", 0, 0, 1, 1)],
            hidden: vec!["other".into()],
        };
        assert!(validate_layout(&ok).is_ok());

        let zero = SavedLayout {
            tiles: vec![tile("cam", 0, 0, 0, 1)],
            hidden: vec![],
        };
        assert!(validate_layout(&zero).is_err());

        let far = SavedLayout {
            tiles: vec![tile("cam", MAX_TILE_OFFSET + 1, 0, 1, 1)],
            hidden: vec![],
        };
        assert!(validate_layout(&far).is_err());

        let unnamed = SavedLayout {
            tiles: vec![tile(" ", 0, 0, 1, 1)],
            hidden: vec![],
        };
        assert!(validate_layout(&unnamed).is_err());

        let hidden_unnamed = SavedLayout {
            tiles: vec![],
            hidden: vec![String::new()],
        };
        assert!(validate_layout(&hidden_unnamed).is_err());

        let crowded = SavedLayout {
            tiles: (0..=MAX_TILES as u32)
                .map(|i| tile(&format!("c{i}"), 0, i, 1, 1))
                .collect(),
            hidden: vec![],
        };
        assert!(
            validate_layout(&crowded)
                .unwrap_err()
                .to_string()
                .contains("at most")
        );
    }

    fn dynamic(slots: &[&str], priority: &[&str]) -> DynamicWall {
        DynamicWall {
            hero_slots: slots.iter().map(|name| name.to_string()).collect(),
            priority_cameras: priority.iter().map(|name| name.to_string()).collect(),
            ignored_objects: vec![],
        }
    }

    #[test]
    fn old_settings_load_with_the_dynamic_wall_off() {
        let settings: Settings = serde_json::from_str(
            r#"{"frigateUrl": "http://a", "wall": {"activity": false}, "layouts": {}}"#,
        )
        .unwrap();
        assert!(!settings.wall.dynamic_wall);
        assert!(settings.dynamic_walls.is_empty());
    }

    #[test]
    fn the_dynamic_wall_saves_with_the_wall_options_for_one_server() {
        let dir = TempDir::new("dynamic");
        let mut store = SettingsStore::open(Some(dir.file()));
        let wall = WallOptions {
            dynamic_wall: true,
            ..WallOptions::default()
        };
        let choices = DynamicWall {
            ignored_objects: vec!["dog".into(), "cat".into()],
            ..dynamic(&["front", "back"], &["maingate"])
        };
        let saved = store
            .set_dynamic_wall(wall, Some("http://a/"), choices.clone())
            .unwrap();
        assert!(saved.wall.dynamic_wall);
        assert_eq!(saved.dynamic_walls["http://a"], choices);
        let reopened = SettingsStore::open(Some(dir.file()));
        assert_eq!(reopened.current().wall, wall);
        assert_eq!(reopened.current().dynamic_walls["http://a"], choices);
        let off = WallOptions::default();
        let saved = store
            .set_dynamic_wall(off, None, DynamicWall::default())
            .unwrap();
        assert!(!saved.wall.dynamic_wall);
        assert_eq!(saved.dynamic_walls["http://a"], choices);
    }

    #[test]
    fn invalid_dynamic_wall_choices_change_nothing() {
        let dir = TempDir::new("dynamic-invalid");
        let mut store = SettingsStore::open(Some(dir.file()));
        let wall = WallOptions {
            dynamic_wall: true,
            ..WallOptions::default()
        };
        for (server, choices) in [
            ("nope", dynamic(&[], &[])),
            ("http://a", dynamic(&["a", "a"], &[])),
            ("http://a", dynamic(&["a", "b", "c"], &[])),
            ("http://a", dynamic(&[" "], &[])),
            ("http://a", dynamic(&[], &[""])),
            (
                "http://a",
                DynamicWall {
                    ignored_objects: vec![" ".into()],
                    ..dynamic(&[], &[])
                },
            ),
            (
                "http://a",
                DynamicWall {
                    ignored_objects: vec!["x".repeat(MAX_OBJECT_LABEL + 1)],
                    ..dynamic(&[], &[])
                },
            ),
            (
                "http://a",
                DynamicWall {
                    ignored_objects: (0..=MAX_IGNORED_OBJECTS).map(|i| format!("o{i}")).collect(),
                    ..dynamic(&[], &[])
                },
            ),
        ] {
            assert!(store.set_dynamic_wall(wall, Some(server), choices).is_err());
        }
        let crowded = DynamicWall {
            priority_cameras: (0..=MAX_TILES).map(|i| format!("c{i}")).collect(),
            ..DynamicWall::default()
        };
        assert!(
            store
                .set_dynamic_wall(wall, Some("http://a"), crowded)
                .unwrap_err()
                .to_string()
                .contains("at most")
        );
        assert!(!dir.file().exists());
        assert_eq!(store.current(), &Settings::default());
    }

    #[test]
    fn a_store_without_a_file_keeps_changes_in_memory() {
        let mut store = SettingsStore::open(None);
        store.set_full_screen(true).unwrap();
        assert!(store.current().full_screen);
    }

    #[test]
    fn a_failed_save_keeps_the_old_settings() {
        let dir = TempDir::new("unwritable");
        fs::create_dir_all(dir.file()).unwrap();
        let mut store = SettingsStore {
            path: Some(dir.file()),
            ..SettingsStore::default()
        };
        let err = store.set_full_screen(true).unwrap_err();
        assert!(matches!(err, SettingsError::Io(_)));
        assert!(
            err.to_string()
                .starts_with("The settings could not be saved")
        );
        assert!(!store.current().full_screen);
    }
}
