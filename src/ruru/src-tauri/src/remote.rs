mod auth;
mod browser;
mod cert;
mod clips;
mod commands;
mod files;
pub(crate) mod people;
mod places;
pub(crate) mod server;
mod status;

use std::{
    net::IpAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State, async_runtime::JoinHandle};

pub(crate) use auth::random_id;
pub(crate) use cert::replace_private;
#[cfg(target_os = "linux")]
pub(crate) use clips::{Clip, address as clip_address, fetch as fetch_clip};

use crate::{
    people::{self as home, People, SharedPeople},
    security,
    settings::{self, RemoteSettings, SharedSettings},
};
use clips::Clips;
pub(crate) use clips::Missing;
use files::{File, Video, Wanted};
use server::{Access, Backend, Refused, SharedSessions, Visitor};

#[derive(Default)]
struct Running {
    task: Option<JoinHandle<()>>,
    error: Option<String>,
    sessions: Option<SharedSessions>,
}

#[derive(Default)]
pub struct RemoteState(tokio::sync::Mutex<Running>);

impl RemoteState {
    pub async fn hold(&self) -> Held<'_> {
        Held(self.0.lock().await)
    }
}

pub struct Held<'a>(tokio::sync::MutexGuard<'a, Running>);

impl Held<'_> {
    pub fn link_key(&self) -> String {
        let sessions = self.0.sessions.as_ref();
        sessions
            .map(|sessions| server::lock(sessions).links().to_string())
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAccess {
    enabled: bool,
    address: String,
    port: u16,
    proxy: String,
    password_set: bool,
    running: bool,
    error: Option<String>,
    certificate: Option<String>,
    certificate_path: Option<String>,
    certificate_name: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAccessInput {
    enabled: bool,
    address: String,
    port: u16,
    proxy: String,
    password: Option<String>,
}

fn clean_address(input: &str) -> Result<url::Url, String> {
    let invalid =
        || "Enter the address you will open, such as https://ruru.example.net.".to_string();
    let url = url::Url::parse(input.trim()).map_err(|_| invalid())?;
    let plain = url.scheme() == "https"
        && url.host_str().is_some_and(|host| !host.is_empty())
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    if plain { Ok(url) } else { Err(invalid()) }
}

fn clean_proxy(input: &str) -> Result<IpAddr, String> {
    let ip: Result<IpAddr, _> = input.trim().parse();
    match ip.map(|ip| ip.to_canonical()) {
        Ok(ip) if !ip.is_unspecified() => Ok(ip),
        _ => Err("Enter the proxy's IP address, such as 192.168.1.10, or 127.0.0.1 when it runs on this computer.".into()),
    }
}

impl RemoteAccessInput {
    fn apply_to(self, saved: &RemoteSettings) -> Result<RemoteSettings, String> {
        let address = if self.enabled || !self.address.trim().is_empty() {
            clean_address(&self.address)?.origin().ascii_serialization()
        } else {
            String::new()
        };
        if self.port < 1024 {
            return Err("Enter a port from 1024 to 65535.".into());
        }
        let proxy = clean_proxy(&self.proxy)?.to_string();
        let password_hash = match self.password.filter(|password| !password.is_empty()) {
            Some(password) => auth::hash(&password)?,
            None => saved.password_hash.clone(),
        };
        if self.enabled && password_hash.is_empty() {
            return Err("Choose a password for remote access.".into());
        }
        Ok(RemoteSettings {
            enabled: self.enabled,
            address,
            port: self.port,
            proxy,
            password_hash,
        })
    }
}

fn access(remote: &RemoteSettings) -> Result<Access, String> {
    if remote.password_hash.is_empty() {
        return Err("Choose a password for remote access.".into());
    }
    let address = clean_address(&remote.address)?;
    Ok(Access {
        proxy: clean_proxy(&remote.proxy)?,
        origin: address.origin().ascii_serialization(),
        host: address.host_str().unwrap_or_default().to_string(),
        password_hash: remote.password_hash.clone(),
    })
}

struct Ruru {
    app: AppHandle,
    clips: Clips,
}

impl Backend for Ruru {
    fn asset(&self, path: &str) -> Option<(Vec<u8>, String)> {
        let asset = self.app.asset_resolver().get(path.into())?;
        Some((asset.bytes, asset.mime_type))
    }

    async fn run(
        &self,
        name: &str,
        args: Value,
        visitor: Visitor,
        confirmed: bool,
    ) -> Result<Value, Refused> {
        let request = commands::Request::parse(name, args).ok_or(Refused::Unknown)?;
        if !request.allowed(&visitor.scope) {
            return Err(Refused::Forbidden);
        }
        if request.needs_password() && !confirmed {
            return Err(Refused::Unconfirmed);
        }
        commands::run(&self.app, request, &visitor)
            .await
            .map_err(Refused::Failed)
    }

    async fn changed(&self) -> u64 {
        security::incidents_changed().await
    }

    async fn link_ends(&self, incident: &str) -> Option<u64> {
        security::incident_link_ends(incident.into()).await
    }

    async fn file(&self, wanted: Wanted) -> Result<File, Refused> {
        match wanted {
            Wanted::Picture { incident, token } => security::incident_picture(incident, token)
                .await
                .map(File::Picture)
                .map_err(|_| Refused::Unknown),
            Wanted::Footage { incident, number } => {
                let path = security::incident_footage(incident, number)
                    .await
                    .map_err(|_| Refused::Unknown)?;
                let size = tokio::fs::metadata(&path)
                    .await
                    .map_err(|_| Refused::Unknown)?
                    .len();
                Ok(File::Video(Video::Kept { path, size }))
            }
            Wanted::Report { incident } => security::incident_export(incident)
                .await
                .map(|(name, html)| File::Report { name, html })
                .map_err(Refused::Failed),
            Wanted::Clip {
                incident,
                camera,
                at,
                play,
            } => {
                let played = format!("{incident}/{camera}/{at}/{play}");
                let recording = security::incident_recording(incident, camera, at)
                    .await
                    .map_err(Refused::Failed)?;
                let base = settings::lock(&self.app.state::<SharedSettings>())
                    .current()
                    .frigate_url
                    .clone()
                    .ok_or_else(|| Refused::Failed("There is no Frigate address.".into()))?;
                let url = clips::address(&base, &recording.camera, recording.from, recording.to)
                    .map_err(Refused::Failed)?;
                self.clips
                    .get(&played, url)
                    .await
                    .map(|clip| File::Video(Video::Clip(clip)))
                    .map_err(|missing| match missing {
                        Missing::Gone if recording.fresh => Refused::NotYet,
                        Missing::Gone => Refused::Gone,
                        Missing::Failed(why) => Refused::Failed(why),
                    })
            }
        }
    }
}

fn saved(app: &AppHandle) -> RemoteSettings {
    settings::lock(&app.state::<SharedSettings>())
        .current()
        .remote
        .clone()
        .unwrap_or_default()
}

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join(cert::FOLDER))
        .map_err(|err| err.to_string())
}

fn load_people(app: &tauri::App) -> SharedPeople {
    let file = app
        .path()
        .app_config_dir()
        .map(|dir| dir.join(home::FILE))
        .unwrap_or_default();
    let people = People::load(file, security::old_gotify);
    if people.saved() {
        security::forget_old_gotify();
    }
    Arc::new(Mutex::new(people))
}

pub fn manage(app: &tauri::App) {
    app.manage(load_people(app));
    app.manage(RemoteState::default());
    app.manage(commands::Install::default());
    app.manage(status::Started::now());
    let app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<RemoteState>();
        restart(&app, &mut *state.0.lock().await).await;
    });
}

async fn restart(app: &AppHandle, running: &mut Running) {
    if let Some(task) = running.task.take() {
        task.abort();
        let _ = task.await;
    }
    running.error = None;
    let remote = settings::lock(&app.state::<SharedSettings>())
        .current()
        .remote
        .clone();
    let Some(remote) = remote else {
        return;
    };
    if !remote.enabled {
        running.sessions = None;
        security::follow_remote(remote, String::new()).await;
        let forgotten =
            folder(app).and_then(|folder| auth::forget(&folder).map_err(|err| err.to_string()));
        if let Err(err) = forgotten {
            eprintln!("Ruru: the signed-in browsers could not be forgotten: {err}");
        }
        return;
    }
    let sessions = folder(app)
        .map(|folder| sessions_for(running.sessions.take(), &folder, &remote.password_hash));
    let started = match sessions {
        Ok(sessions) => {
            let links = server::lock(&sessions).links().to_string();
            running.sessions = Some(sessions.clone());
            security::follow_remote(remote.clone(), links).await;
            start(app, &remote, sessions).await
        }
        Err(err) => Err(err),
    };
    match started {
        Ok(task) => running.task = Some(task),
        Err(err) => {
            eprintln!("Ruru: remote access is not running: {err}");
            running.error = Some(err);
        }
    }
}

fn sessions_for(
    before: Option<SharedSessions>,
    folder: &Path,
    password_hash: &str,
) -> SharedSessions {
    before
        .filter(|sessions| server::lock(sessions).belong_to(password_hash))
        .unwrap_or_else(|| Arc::new(Mutex::new(auth::Sessions::load(folder, password_hash))))
}

async fn start(
    app: &AppHandle,
    remote: &RemoteSettings,
    sessions: SharedSessions,
) -> Result<JoinHandle<()>, String> {
    let access = access(remote)?;
    let folder = folder(app)?;
    let tls = tauri::async_runtime::spawn_blocking(move || {
        cert::load_or_create(&folder).and_then(|identity| cert::tls(&identity))
    })
    .await
    .map_err(|err| err.to_string())??;
    let listener = server::bind(access.proxy, remote.port)
        .await
        .map_err(|err| format!("Ruru can't listen on port {}: {err}", remote.port))?;
    let cache = app.path().app_cache_dir().map_err(|err| err.to_string())?;
    let backend = Ruru {
        app: app.clone(),
        clips: Clips::new(cache.join(clips::FOLDER))?,
    };
    let people = app.state::<SharedPeople>().inner().clone();
    Ok(tauri::async_runtime::spawn(server::serve(
        listener, tls, access, sessions, people, backend,
    )))
}

fn describe(app: &AppHandle, running: &Running) -> RemoteAccess {
    let remote = saved(app);
    let path = folder(app).ok().map(|dir| dir.join(cert::CERTIFICATE));
    let certificate = path
        .as_ref()
        .and_then(|path| std::fs::read_to_string(path).ok());
    RemoteAccess {
        enabled: remote.enabled,
        address: remote.address,
        port: remote.port,
        proxy: remote.proxy,
        password_set: !remote.password_hash.is_empty(),
        running: running.task.is_some(),
        error: running.error.clone(),
        certificate_path: certificate
            .is_some()
            .then(|| path.map(|path| path.display().to_string()))
            .flatten(),
        certificate,
        certificate_name: cert::NAME,
    }
}

#[tauri::command]
pub async fn remote_access(
    app: AppHandle,
    state: State<'_, RemoteState>,
) -> Result<RemoteAccess, String> {
    let running = state.0.lock().await;
    Ok(describe(&app, &running))
}

#[tauri::command]
pub async fn save_remote_access(
    app: AppHandle,
    state: State<'_, RemoteState>,
    input: RemoteAccessInput,
) -> Result<RemoteAccess, String> {
    let mut running = state.0.lock().await;
    save(&app, input).await?;
    restart(&app, &mut running).await;
    Ok(describe(&app, &running))
}

async fn save(app: &AppHandle, input: RemoteAccessInput) -> Result<(), String> {
    let before = saved(app);
    let next = tauri::async_runtime::spawn_blocking(move || input.apply_to(&before))
        .await
        .map_err(|err| err.to_string())??;
    settings::lock(&app.state::<SharedSettings>())
        .set_remote(next)
        .map_err(|err| err.to_string())?;
    Ok(())
}

async fn save_from_browser(
    app: &AppHandle,
    input: RemoteAccessInput,
) -> Result<RemoteAccess, String> {
    let state = app.state::<RemoteState>();
    let running = state.0.lock().await;
    save(app, input).await?;
    let answer = describe(app, &running);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let state = app.state::<RemoteState>();
        restart(&app, &mut *state.0.lock().await).await;
    });
    Ok(answer)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    pub use cert::tests::TempDir;

    fn input() -> RemoteAccessInput {
        RemoteAccessInput {
            enabled: true,
            address: " https://Ruru.Example.net/ ".into(),
            port: 8791,
            proxy: " 10.0.3.7 ".into(),
            password: Some("correct horse battery".into()),
        }
    }

    #[test]
    fn what_was_typed_is_cleaned_and_the_password_hashed() {
        let saved = input().apply_to(&RemoteSettings::default()).unwrap();
        assert_eq!(saved.address, "https://ruru.example.net");
        assert_eq!(saved.proxy, "10.0.3.7");
        assert!(auth::matches(&saved.password_hash, "correct horse battery"));
        let access = access(&saved).unwrap();
        assert_eq!(access.origin, "https://ruru.example.net");
        assert_eq!(access.host, "ruru.example.net");
    }

    #[test]
    fn an_empty_password_keeps_the_saved_one_but_there_must_be_one() {
        let without = |password: Option<&str>| RemoteAccessInput {
            password: password.map(Into::into),
            ..input()
        };
        let before = RemoteSettings {
            password_hash: "kept".into(),
            ..Default::default()
        };
        for empty in [None, Some("")] {
            let kept = without(empty).apply_to(&before).unwrap();
            assert_eq!(kept.password_hash, "kept");
            assert!(without(empty).apply_to(&RemoteSettings::default()).is_err());
        }
    }

    #[test]
    fn browsers_stay_signed_in_until_the_password_changes() {
        let dir = cert::tests::TempDir::new();
        let first = sessions_for(None, &dir.0, "one");
        let now = auth::now();
        let opened = server::lock(&first).open("sam", "A browser".into(), true, now);
        let token = opened.unwrap();
        let (code, _) = server::lock(&first).add_code("sam", now).unwrap();
        let same = sessions_for(Some(first), &dir.0, "one");
        assert!(server::lock(&same).touch(&token, now).is_some());
        let links = server::lock(&same).links().to_string();
        let changed = sessions_for(Some(same), &dir.0, "two");
        let mut changed = server::lock(&changed);
        assert!(changed.touch(&token, now).is_none());
        assert_eq!(changed.use_code(&code, now), None);
        assert_ne!(changed.links(), links);
    }

    #[test]
    fn the_key_of_links_cannot_change_while_it_is_held() {
        let dir = cert::tests::TempDir::new();
        let sessions = sessions_for(None, &dir.0, "one");
        let key = server::lock(&sessions).links().to_string();
        let state = RemoteState::default();
        tauri::async_runtime::block_on(async {
            assert_eq!(state.hold().await.link_key(), "", "it is off");
            state.0.lock().await.sessions = Some(sessions);
            let held = state.hold().await;
            assert_eq!(held.link_key(), key);
            assert!(state.0.try_lock().is_err());
        });
    }

    #[test]
    fn addresses_that_are_not_a_plain_https_origin_are_refused() {
        for bad in [
            "",
            "ruru.example.net",
            "http://ruru.example.net",
            "https://ruru.example.net/path",
            "https://user:pass@ruru.example.net",
            "https://ruru.example.net/?a",
        ] {
            assert!(clean_address(bad).is_err(), "{bad}");
        }
        let port = clean_address("https://ruru.example.net:8443").unwrap();
        assert_eq!(
            port.origin().ascii_serialization(),
            "https://ruru.example.net:8443"
        );
    }

    #[test]
    fn the_proxy_is_one_ip_address() {
        assert_eq!(
            clean_proxy("::ffff:10.0.3.7").unwrap().to_string(),
            "10.0.3.7"
        );
        for bad in ["", "caddy", "10.0.0.0/16", "0.0.0.0", "::"] {
            assert!(clean_proxy(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn it_can_be_saved_off_before_it_is_filled_in() {
        let off = RemoteAccessInput {
            enabled: false,
            address: String::new(),
            password: None,
            ..input()
        };
        let saved = off.apply_to(&RemoteSettings::default()).unwrap();
        assert!(!saved.enabled);
        let low = RemoteAccessInput {
            port: 80,
            ..input()
        };
        assert!(low.apply_to(&saved).is_err());
    }
}
