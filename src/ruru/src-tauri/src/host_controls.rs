//! Optional controls for a Ruru installation managed by Ubuntu's user systemd.

#[cfg(target_os = "linux")]
mod agent;
#[cfg(any(target_os = "linux", all(test, unix)))]
mod approval;
#[cfg(target_os = "linux")]
mod mutter;
#[cfg(target_os = "linux")]
mod reboot;
#[cfg(target_os = "linux")]
mod samples;
#[cfg(target_os = "linux")]
mod setup;
#[cfg(target_os = "linux")]
mod system;

/// Handles the Linux package's agent and managed launcher entry points.
#[cfg(target_os = "linux")]
pub fn dispatch() -> Option<Result<(), String>> {
    let mode = std::env::args().nth(1);
    match mode.as_deref() {
        Some("--host-agent") => return Some(agent::run()),
        Some("--host-activate") => return Some(setup::activate()),
        _ => {}
    }
    if !setup::installed() {
        return None;
    }
    match setup::recover_before_open() {
        Err(error) => Some(Err(error)),
        Ok(false) => Some(Ok(())),
        Ok(true) if mode.as_deref() == Some("--managed-wall") && !setup::enabled() => Some(Ok(())),
        Ok(true) if mode.as_deref() == Some("--managed-wall") => {
            system::prepare_managed_wall().err().map(Err)
        }
        Ok(true) if setup::enabled() && system::in_wall_service() => Some(Ok(())),
        Ok(true) if setup::enabled() => Some(system::open_wall()),
        Ok(true) => None,
    }
}

/// Whether the independent agent owns Display discovery and commands.
pub fn enabled() -> bool {
    #[cfg(target_os = "linux")]
    {
        setup::installed() && setup::enabled()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Confirms successful app setup to the systemd unit waiting for readiness.
pub fn app_ready() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if std::env::args().nth(1).as_deref() == Some("--managed-wall") {
        return system::notify_ready();
    }
    Ok(())
}

/// The account the agent signs in with. Mirrors `HostControlsCredentials`
/// in src/app/api.ts.
#[derive(serde::Deserialize)]
pub struct HostControlsCredentials {
    /// Use the wall's saved account; `username` and `password` are ignored.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    #[serde(default)]
    shared: bool,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    username: String,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    password: String,
}

/// Mirrors `HostControlsStatus` in src/app/api.ts.
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostControlsStatus {
    supported: bool,
    enabled: bool,
    connected: bool,
    cleanup_pending: bool,
    message: Option<String>,
    reboot_enabled: bool,
    reboot_available: bool,
    reboot_can_authorise: bool,
    reboot_message: Option<String>,
}

/// Reports host control availability and the independent agent's status.
#[tauri::command]
pub async fn host_controls_status() -> Result<HostControlsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        tauri::async_runtime::spawn_blocking(setup::status)
            .await
            .map_err(|err| err.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(HostControlsStatus::default())
    }
}

/// Tests the independent agent credentials against the saved broker.
#[tauri::command]
pub async fn test_host_controls(
    store: tauri::State<'_, crate::settings::SharedSettings>,
    credentials: HostControlsCredentials,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let saved = crate::settings::lock(&store).current().mqtt.clone();
        setup::test(saved, credentials).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (store, credentials);
        Err("Host controls are available on Ubuntu.".into())
    }
}

/// Migrates the wall to the service and enables the agent after local consent.
#[tauri::command]
pub async fn enable_host_controls(
    app: tauri::AppHandle,
    store: tauri::State<'_, crate::settings::SharedSettings>,
    credentials: HostControlsCredentials,
    consent: bool,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let _guard = setup::CHANGE.lock().await;
        let saved = crate::settings::lock(&store).current().mqtt.clone();
        setup::enable(saved, credentials, consent).await?;
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, store, credentials, consent);
        Err("Host controls are available on Ubuntu.".into())
    }
}

/// As [`enable_host_controls`], for a browser: Ruru restarts a moment later,
/// so the answer gets there first.
pub async fn enable_from_browser(
    app: tauri::AppHandle,
    credentials: HostControlsCredentials,
    consent: bool,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        let guard = setup::CHANGE.lock().await;
        let saved = crate::settings::lock(&app.state::<crate::settings::SharedSettings>())
            .current()
            .mqtt
            .clone();
        setup::enable(saved, credentials, consent).await?;
        tauri::async_runtime::spawn(async move {
            // Nothing else may change until Ruru has gone.
            let _guard = guard;
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            app.exit(0);
        });
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, credentials, consent);
        Err("Host controls are available on Ubuntu.".into())
    }
}

/// Disables the agent, restores startup settings and clears retained entities.
#[tauri::command]
pub async fn disable_host_controls(app: tauri::AppHandle) -> Result<HostControlsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        let _guard = setup::CHANGE.lock().await;
        let message = setup::disable().await?;
        crate::mqtt::restart(&app);
        let mut status = host_controls_status().await?;
        status.message = message;
        Ok(status)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Err("Host controls are available on Ubuntu.".into())
    }
}

/// Changes the separate opt-in for reboot without restarting the wall.
#[tauri::command]
pub async fn set_host_reboot(enabled: bool) -> Result<HostControlsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        let _guard = setup::CHANGE.lock().await;
        let config = tauri::async_runtime::spawn_blocking(move || {
            setup::check_platform()?;
            if !setup::enabled() {
                return Err("Enable host controls before enabling reboot.".into());
            }
            if enabled && reboot::setting()? != Some(true) {
                setup::read_config().map(Some)
            } else {
                Ok(None)
            }
        })
        .await
        .map_err(|err| err.to_string())??;
        if let Some(config) = config {
            agent::test_reboot(&config).await?;
        }
        tauri::async_runtime::spawn_blocking(move || {
            if enabled {
                setup::upgrade_reboot_agent()?;
            }
            reboot::set(enabled)?;
            Ok(setup::status())
        })
        .await
        .map_err(|err| err.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = enabled;
        Err("Host reboot is available on Ubuntu.".into())
    }
}

/// Offers local administrator approval for the normal logind reboot permission.
#[tauri::command]
pub async fn authorise_host_reboot() -> Result<HostControlsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        let _guard = setup::CHANGE.lock().await;
        tauri::async_runtime::spawn_blocking(|| {
            setup::check_platform()?;
            if !setup::enabled() {
                return Err("Enable host controls before authorising reboot.".into());
            }
            reboot::authorise()?;
            Ok(setup::status())
        })
        .await
        .map_err(|err| err.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("Host reboot is available on Ubuntu.".into())
    }
}

/// Approves reboot from a browser, with the password of an administrator
/// instead of a prompt on this computer. It is used once and never kept.
pub async fn approve_host_reboot(
    administrator_password: String,
) -> Result<HostControlsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        let _guard = setup::CHANGE.lock().await;
        tauri::async_runtime::spawn_blocking(move || {
            setup::check_platform()?;
            if !setup::enabled() {
                return Err("Enable host controls before approving reboot.".into());
            }
            reboot::approve(&administrator_password)?;
            Ok(setup::status())
        })
        .await
        .map_err(|err| err.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = administrator_password;
        Err("Host reboot is available on Ubuntu.".into())
    }
}

#[cfg(target_os = "linux")]
pub(crate) use agent::device;
#[cfg(target_os = "linux")]
pub(crate) use setup::{CHANGE, app_config_dir, check_wall_broker, installed, write_private};
#[cfg(target_os = "linux")]
pub(crate) use system::ctl;

/// Restarts the wall through its user service when an update was installed there.
pub fn restart_after_update(app: &tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if std::env::args().nth(1).as_deref() == Some("--managed-wall") {
        if setup::enabled() {
            system::ctl(&["--no-block", "restart", system::WALL, system::AGENT])?;
        } else {
            setup::schedule_takeover()?;
            app.exit(0);
        }
        return Ok(());
    }
    app.restart()
}

/// Keeps a managed wall running through its package transaction.
pub fn lock_update_install() -> Result<Option<std::fs::File>, String> {
    #[cfg(target_os = "linux")]
    if system::in_wall_service() {
        return system::lock_wall_operation().map(Some);
    }
    Ok(None)
}
