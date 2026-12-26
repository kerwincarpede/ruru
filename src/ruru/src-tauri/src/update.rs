use std::{
    sync::{
        Mutex, MutexGuard,
        mpsc::{self, RecvTimeoutError},
    },
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::settings::{self, Settings, SharedSettings, UpdateChannel};

pub const STABLE_ENDPOINT: &str =
    "https://github.com/kerwincarpede/ruru/releases/latest/download/latest.json";
const EDGE_ENDPOINT: &str =
    "https://raw.githubusercontent.com/kerwincarpede/ruru/updates/edge.json";

fn endpoint(channel: UpdateChannel) -> &'static str {
    match channel {
        UpdateChannel::Stable => STABLE_ENDPOINT,
        UpdateChannel::Edge => EDGE_ENDPOINT,
    }
}

pub struct Pending<T>(Mutex<Option<(UpdateChannel, T)>>);

impl<T> Default for Pending<T> {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

const CHECK_AGAIN: &str = "Check for updates again.";

impl<T> Pending<T> {
    fn lock(&self) -> MutexGuard<'_, Option<(UpdateChannel, T)>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn keep(&self, channel: UpdateChannel, found: Option<T>) {
        *self.lock() = found.map(|update| (channel, update));
    }

    fn take(&self, channel: UpdateChannel) -> Result<T, String> {
        let found = self.lock().take();
        let Some((checked, update)) = found else {
            return Err(format!("There is no update to install. {CHECK_AGAIN}"));
        };
        if checked != channel {
            return Err(format!("The update channel changed. {CHECK_AGAIN}"));
        }
        Ok(update)
    }

    fn put_back(&self, channel: UpdateChannel, update: T) {
        let mut pending = self.lock();
        if pending.is_none() {
            *pending = Some((channel, update));
        }
    }
}

pub type PendingUpdate = Pending<Update>;

fn saved_channel(state: &SharedSettings) -> UpdateChannel {
    settings::lock(state).current().update_channel
}

pub async fn check(app: &AppHandle) -> Result<Option<String>, String> {
    let channel = saved_channel(&app.state::<SharedSettings>());
    let failed = |err: tauri_plugin_updater::Error| format!("Could not check for updates: {err}");
    let url = Url::parse(endpoint(channel)).map_err(|err| err.to_string())?;
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(failed)?
        .build()
        .map_err(failed)?
        .check()
        .await
        .map_err(failed)?;
    let version = update.as_ref().map(|update| update.version.clone());
    app.state::<PendingUpdate>().keep(channel, update);
    Ok(version)
}

async fn download(
    app: &AppHandle,
    automatic: bool,
) -> Result<(UpdateChannel, Update, Vec<u8>, Announcer<'_>), String> {
    let channel = saved_channel(&app.state::<SharedSettings>());
    let pending = app.state::<PendingUpdate>();
    let update = pending.take(channel)?;
    let announcer = Announcer {
        app,
        version: update.version.clone(),
        automatic,
    };
    announcer.downloading(None);
    let mut progress = Progress::default();
    let downloaded = update
        .download(
            |chunk, total| {
                if let Some(percent) = progress.add(chunk, total) {
                    announcer.downloading(Some(percent));
                }
            },
            || {},
        )
        .await;
    match downloaded {
        Ok(bytes) => {
            announcer.installing();
            Ok((channel, update, bytes, announcer))
        }
        Err(err) => {
            pending.put_back(channel, update);
            let message = format!("The update could not be downloaded: {err}");
            announcer.failed(&message);
            Err(message)
        }
    }
}

#[derive(Debug, Default)]
struct Progress {
    received: u64,
    percent: Option<u8>,
}

impl Progress {
    fn add(&mut self, chunk: usize, total: Option<u64>) -> Option<u8> {
        self.received = self
            .received
            .saturating_add(u64::try_from(chunk).unwrap_or(u64::MAX));
        let total = total.filter(|total| *total > 0)?;
        let percent = u8::try_from((self.received.min(total) * 100) / total).unwrap_or(100);
        if self.percent == Some(percent) {
            return None;
        }
        self.percent = Some(percent);
        Some(percent)
    }
}

struct Announcer<'a> {
    app: &'a AppHandle,
    version: String,
    automatic: bool,
}

impl Announcer<'_> {
    fn announce(&self, status: UpdateStatus) {
        let _ = self.app.emit(UPDATE_STATUS_EVENT, status);
    }

    fn downloading(&self, percent: Option<u8>) {
        self.announce(UpdateStatus::Downloading {
            version: self.version.clone(),
            percent,
        });
    }

    fn installing(&self) {
        self.announce(UpdateStatus::Installing {
            version: self.version.clone(),
        });
    }

    fn failed(&self, message: &str) {
        self.announce(UpdateStatus::Failed {
            version: self.version.clone(),
            message: message.into(),
            automatic: self.automatic,
        });
    }
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    check(&app).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    let (channel, update, bytes, announcer) = download(&app, false).await?;
    install_and_restart(&app, channel, update, bytes)
        .inspect_err(|message| announcer.failed(message))
}

pub async fn check_for_home_assistant(app: &AppHandle) -> Result<Option<String>, String> {
    match fake_update() {
        Some(version) => Ok(Some(version)),
        None => check(app).await,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Installed {
    Faked,
    Restarting,
}

trait Relaunch {
    fn save_full_screen(&mut self, full_screen: bool) -> Result<bool, String>;
    fn install(&mut self, bytes: Vec<u8>) -> Result<(), String>;
    fn restart(&mut self) -> Result<(), String>;
    fn keep_pending(&mut self);
}

fn relaunch_full_screen(steps: &mut impl Relaunch, bytes: Vec<u8>) -> Result<Installed, String> {
    let before = match steps.save_full_screen(true) {
        Ok(before) => before,
        Err(err) => {
            steps.keep_pending();
            return Err(err);
        }
    };
    if let Err(err) = steps.install(bytes) {
        steps.keep_pending();
        if !before && let Err(undo) = steps.save_full_screen(false) {
            eprintln!("Ruru: full screen could not be put back: {undo}");
        }
        return Err(err);
    }
    steps.restart()?;
    Ok(Installed::Restarting)
}

fn fake_install(steps: &mut impl Relaunch) -> Result<Installed, String> {
    steps.save_full_screen(true)?;
    Ok(Installed::Faked)
}

struct AppRelaunch<'a> {
    app: &'a AppHandle,
    update: Option<(UpdateChannel, Update)>,
}

impl Relaunch for AppRelaunch<'_> {
    fn save_full_screen(&mut self, full_screen: bool) -> Result<bool, String> {
        let state = self.app.state::<SharedSettings>();
        let mut store = settings::lock(&state);
        let before = store.current().full_screen;
        store
            .set_full_screen(full_screen)
            .map_err(|err| err.to_string())?;
        Ok(before)
    }

    fn install(&mut self, bytes: Vec<u8>) -> Result<(), String> {
        let (_, update) = self
            .update
            .as_ref()
            .ok_or_else(|| format!("There is no update to install. {CHECK_AGAIN}"))?;
        update
            .install(bytes)
            .map_err(|err| format!("The update could not be installed: {err}"))
    }

    fn restart(&mut self) -> Result<(), String> {
        crate::host_controls::restart_after_update(self.app)
    }

    fn keep_pending(&mut self) {
        if let Some((channel, update)) = self.update.take() {
            self.app.state::<PendingUpdate>().put_back(channel, update);
        }
    }
}

pub async fn install_for_home_assistant(app: &AppHandle) -> Result<Installed, String> {
    if fake_update().is_some() {
        return fake_install(&mut AppRelaunch { app, update: None });
    }
    let (channel, update, bytes, announcer) = download(app, false).await?;
    let installed = (|| {
        let _install = match crate::host_controls::lock_update_install() {
            Ok(guard) => guard,
            Err(error) => {
                app.state::<PendingUpdate>().put_back(channel, update);
                return Err(error);
            }
        };
        relaunch_full_screen(
            &mut AppRelaunch {
                app,
                update: Some((channel, update)),
            },
            bytes,
        )
    })();
    if let Err(message) = &installed {
        announcer.failed(message);
    }
    installed
}

pub const AUTO_CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

pub const UPDATE_STATUS_EVENT: &str = "update-status";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UpdateStatus {
    Downloading {
        version: String,
        percent: Option<u8>,
    },
    Installing {
        version: String,
    },
    Failed {
        version: String,
        message: String,
        automatic: bool,
    },
}

pub struct AutoUpdater(Mutex<mpsc::Sender<()>>);

impl AutoUpdater {
    fn wake(&self) {
        let sender = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = sender.send(());
    }
}

fn every(interval: Duration, wake: &mpsc::Receiver<()>, mut tick: impl FnMut()) {
    loop {
        tick();
        match wake.recv_timeout(interval) {
            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

pub fn start_auto_updates(app: AppHandle) -> AutoUpdater {
    let (sender, wake) = mpsc::channel();
    std::thread::spawn(move || {
        every(AUTO_CHECK_INTERVAL, &wake, || {
            if !settings::lock(&app.state::<SharedSettings>())
                .current()
                .auto_update
            {
                return;
            }
            if let Err(err) = tauri::async_runtime::block_on(auto_update(&app)) {
                eprintln!("Ruru: automatic update: {err}");
            }
        });
    });
    AutoUpdater(Mutex::new(sender))
}

async fn auto_update(app: &AppHandle) -> Result<(), String> {
    if let Some(version) = fake_update() {
        let _ = app.emit(UPDATE_STATUS_EVENT, UpdateStatus::Installing { version });
        return Ok(());
    }
    if check(app).await?.is_none() {
        return Ok(());
    }
    let (channel, update, bytes, announcer) = download(app, true).await?;
    install_and_restart(app, channel, update, bytes)
        .inspect_err(|message| announcer.failed(message))
}

fn install_and_restart(
    app: &AppHandle,
    channel: UpdateChannel,
    update: Update,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let _install = match crate::host_controls::lock_update_install() {
        Ok(guard) => guard,
        Err(error) => {
            app.state::<PendingUpdate>().put_back(channel, update);
            return Err(error);
        }
    };
    if let Err(err) = update.install(bytes) {
        app.state::<PendingUpdate>().put_back(channel, update);
        return Err(format!("The update could not be installed: {err}"));
    }
    crate::host_controls::restart_after_update(app)
}

#[tauri::command]
pub async fn set_auto_update(
    state: State<'_, SharedSettings>,
    updater: State<'_, AutoUpdater>,
    enabled: bool,
) -> Result<Settings, String> {
    let saved = settings::lock(&state)
        .set_auto_update(enabled)
        .map(Settings::for_page)
        .map_err(|err| err.to_string())?;
    if enabled {
        updater.wake();
    }
    Ok(saved)
}

pub const FAKE_UPDATE_VAR: &str = "RURU_FAKE_UPDATE";

pub const FAKE_UPDATE_VERSION: &str = "99.0.0";

pub fn fake_update_version(value: Option<&str>, debug: bool) -> Option<String> {
    if !debug {
        return None;
    }
    match value.map(str::trim) {
        None | Some("") => None,
        Some("1") => Some(FAKE_UPDATE_VERSION.into()),
        Some(version) => Some(version.into()),
    }
}

fn fake_update_from(lookup: impl Fn(&str) -> Option<String>, debug: bool) -> Option<String> {
    fake_update_version(lookup(FAKE_UPDATE_VAR).as_deref(), debug)
}

#[tauri::command]
pub fn fake_update() -> Option<String> {
    fake_update_from(|name| std::env::var(name).ok(), cfg!(debug_assertions))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_schedule_ticks_at_once_on_each_wake_and_stops_with_its_senders() {
        let (sender, wake) = mpsc::channel();
        sender.send(()).unwrap();
        sender.send(()).unwrap();
        drop(sender);
        let mut ticks = 0;
        every(Duration::from_secs(3600), &wake, || ticks += 1);
        assert_eq!(ticks, 3);
    }

    #[test]
    fn the_schedule_ticks_again_when_the_interval_passes() {
        let (sender, wake) = mpsc::channel::<()>();
        let mut sender = Some(sender);
        let mut ticks = 0;
        every(Duration::from_millis(1), &wake, || {
            ticks += 1;
            if ticks == 3 {
                sender.take();
            }
        });
        assert_eq!(ticks, 3);
    }

    #[test]
    fn update_status_serialises_as_the_page_expects() {
        assert_eq!(
            serde_json::to_value(UpdateStatus::Downloading {
                version: "0.4.1".into(),
                percent: Some(42)
            })
            .unwrap(),
            serde_json::json!({ "state": "downloading", "version": "0.4.1", "percent": 42 })
        );
        assert_eq!(
            serde_json::to_value(UpdateStatus::Downloading {
                version: "0.4.1".into(),
                percent: None
            })
            .unwrap(),
            serde_json::json!({ "state": "downloading", "version": "0.4.1", "percent": null })
        );
        assert_eq!(
            serde_json::to_value(UpdateStatus::Installing {
                version: "0.4.1".into()
            })
            .unwrap(),
            serde_json::json!({ "state": "installing", "version": "0.4.1" })
        );
        assert_eq!(
            serde_json::to_value(UpdateStatus::Failed {
                version: "0.4.1".into(),
                message: "No disk space".into(),
                automatic: true
            })
            .unwrap(),
            serde_json::json!({ "state": "failed", "version": "0.4.1", "message": "No disk space", "automatic": true })
        );
    }

    #[test]
    fn progress_moves_on_whole_percentages() {
        let mut progress = Progress::default();
        assert_eq!(progress.add(0, Some(1000)), Some(0));
        assert_eq!(progress.add(4, Some(1000)), None);
        assert_eq!(progress.add(6, Some(1000)), Some(1));
        assert_eq!(progress.add(490, Some(1000)), Some(50));
        assert_eq!(progress.add(600, Some(1000)), Some(100));
        assert_eq!(progress.add(10, Some(1000)), None);
    }

    #[test]
    fn progress_without_a_size_has_no_percentage() {
        let mut progress = Progress::default();
        assert_eq!(progress.add(500, None), None);
        assert_eq!(progress.add(500, Some(0)), None);
        assert_eq!(progress.add(0, Some(2000)), Some(50));
    }

    #[test]
    fn each_channel_reads_one_manifest_without_the_rate_limited_api() {
        for channel in [UpdateChannel::Stable, UpdateChannel::Edge] {
            let url = Url::parse(endpoint(channel)).unwrap();
            assert_eq!(url.scheme(), "https");
            assert_ne!(url.host_str(), Some("api.github.com"));
            assert!(url.path().ends_with(".json"));
        }
        assert_ne!(
            endpoint(UpdateChannel::Stable),
            endpoint(UpdateChannel::Edge)
        );
    }

    #[test]
    fn stable_is_the_endpoint_in_tauri_conf() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["plugins"]["updater"]["endpoints"][0],
            STABLE_ENDPOINT
        );
    }

    #[test]
    fn a_release_build_never_fakes_an_update() {
        assert_eq!(fake_update_version(Some("1"), false), None);
        assert_eq!(fake_update_version(Some("0.2.0"), false), None);
    }

    #[test]
    fn unset_or_empty_checks_for_a_real_update() {
        assert_eq!(fake_update_version(None, true), None);
        assert_eq!(fake_update_version(Some(""), true), None);
        assert_eq!(fake_update_version(Some("  "), true), None);
    }

    #[test]
    fn one_offers_the_fake_version_and_anything_else_is_the_version() {
        assert_eq!(
            fake_update_version(Some("1"), true).as_deref(),
            Some(FAKE_UPDATE_VERSION)
        );
        assert_eq!(
            fake_update_version(Some(" 0.2.0 "), true).as_deref(),
            Some("0.2.0")
        );
    }

    fn env(name: &'static str, value: &'static str) -> impl Fn(&str) -> Option<String> {
        move |asked| (asked == name).then(|| value.to_string())
    }

    #[test]
    fn the_command_reads_ruru_fake_update() {
        assert_eq!(
            fake_update_from(env("RURU_FAKE_UPDATE", "1"), true).as_deref(),
            Some("99.0.0")
        );
        assert_eq!(
            fake_update_from(env("RURU_FAKE_UPDATE", "0.2.0"), true).as_deref(),
            Some("0.2.0")
        );
        assert_eq!(fake_update_from(env("RURU_FAKE_UPDATE", "1"), false), None);
    }

    #[test]
    fn a_pending_update_is_taken_once_and_only_on_its_channel() {
        let pending = Pending::default();
        let empty = pending.take(UpdateChannel::Stable).unwrap_err();
        assert!(empty.contains("no update") && empty.contains(CHECK_AGAIN));
        pending.keep(UpdateChannel::Stable, Some("1.0.0"));
        assert_eq!(pending.take(UpdateChannel::Stable), Ok("1.0.0"));
        assert!(pending.take(UpdateChannel::Stable).is_err());
        pending.keep(UpdateChannel::Edge, Some("1.1.0"));
        let moved = pending.take(UpdateChannel::Stable).unwrap_err();
        assert!(moved.contains("channel changed") && moved.contains(CHECK_AGAIN));
        assert!(include_str!("../../src/app/updates.ts").contains(CHECK_AGAIN));
        pending.keep(UpdateChannel::Stable, Some("1.0.0"));
        pending.keep(UpdateChannel::Stable, None);
        assert!(pending.take(UpdateChannel::Stable).is_err());
    }

    #[test]
    fn a_failed_download_keeps_the_update_unless_a_new_check_replaced_it() {
        let pending = Pending::default();
        pending.put_back(UpdateChannel::Stable, "1.0.0");
        assert_eq!(pending.take(UpdateChannel::Stable), Ok("1.0.0"));
        pending.keep(UpdateChannel::Edge, Some("1.1.0"));
        pending.put_back(UpdateChannel::Stable, "1.0.0");
        assert_eq!(pending.take(UpdateChannel::Edge), Ok("1.1.0"));
    }

    #[derive(Default)]
    struct Steps {
        full_screen: bool,
        fail_install: bool,
        done: Vec<String>,
    }

    impl Relaunch for Steps {
        fn save_full_screen(&mut self, full_screen: bool) -> Result<bool, String> {
            self.done.push(format!("full screen {full_screen}"));
            Ok(std::mem::replace(&mut self.full_screen, full_screen))
        }

        fn install(&mut self, bytes: Vec<u8>) -> Result<(), String> {
            self.done.push(format!("install {}", bytes.len()));
            if self.fail_install {
                Err("broken".into())
            } else {
                Ok(())
            }
        }

        fn restart(&mut self) -> Result<(), String> {
            self.done.push("restart".into());
            Ok(())
        }

        fn keep_pending(&mut self) {
            self.done.push("keep pending".into());
        }
    }

    #[test]
    fn a_real_install_saves_full_screen_then_installs_and_restarts() {
        let mut steps = Steps::default();
        assert_eq!(
            relaunch_full_screen(&mut steps, vec![0; 3]),
            Ok(Installed::Restarting)
        );
        assert_eq!(steps.done, ["full screen true", "install 3", "restart"]);
        assert!(steps.full_screen);
    }

    #[test]
    fn a_failed_install_keeps_the_update_puts_full_screen_back_and_does_not_restart() {
        let mut steps = Steps {
            fail_install: true,
            ..Steps::default()
        };
        assert_eq!(
            relaunch_full_screen(&mut steps, Vec::new()),
            Err("broken".into())
        );
        assert_eq!(
            steps.done,
            [
                "full screen true",
                "install 0",
                "keep pending",
                "full screen false"
            ]
        );
        assert!(!steps.full_screen);
        let mut steps = Steps {
            full_screen: true,
            fail_install: true,
            ..Steps::default()
        };
        assert!(relaunch_full_screen(&mut steps, Vec::new()).is_err());
        assert_eq!(
            steps.done,
            ["full screen true", "install 0", "keep pending"]
        );
        assert!(steps.full_screen);
    }

    #[test]
    fn a_fake_install_only_saves_full_screen() {
        let mut steps = Steps::default();
        assert_eq!(fake_install(&mut steps), Ok(Installed::Faked));
        assert_eq!(steps.done, ["full screen true"]);
        assert!(steps.full_screen);
    }

    #[test]
    fn other_variables_fake_nothing() {
        assert_eq!(fake_update_from(env("FAKE_UPDATE", "1"), true), None);
        assert_eq!(fake_update_from(|_| None, true), None);
    }
}
