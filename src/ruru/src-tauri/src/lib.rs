use serde::Serialize;
use tauri::Manager;

mod attempts;
mod display;
mod frigate;
/// Entry points for the packaged host controls.
pub mod host_controls;
mod instance;
mod menu;
mod mqtt;
mod playback;
mod remote;
/// The security agent's service and its settings.
pub mod security;
mod settings;
mod update;
mod webview;

/// The app's name and version, for the window footer.
///
/// Mirrored by `AppInfo` in `src/app/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    /// This copy brings the security agent, so Settings offers it.
    pub security_agent: bool,
}

/// Ruru's name and the version this binary was built as, so the page shows
/// the version that is actually running. Not `pub`: a public command at the
/// crate root clashes with the macros `#[tauri::command]` exports (E0255).
#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    AppInfo {
        name: "Ruru".into(),
        version: app_version(app.package_info()),
        security_agent: security::supported(),
    }
}

/// The version this build is: `tauri.conf.json`'s, which a release stamps
/// and the updater compares. `Cargo.toml`'s stays at its placeholder.
pub fn app_version(package: &tauri::PackageInfo) -> String {
    package.version.to_string()
}

/// Starts the app. Kept thin: each feature lives in its own module and only
/// its commands are registered here.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    webview::prepare_environment();
    tauri::Builder::default()
        .plugin(instance::plugin())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::PendingUpdate::default())
        .setup(|app| {
            let full_screen = settings::manage(app);
            mqtt::manage(app);
            app.manage(update::start_auto_updates(app.handle().clone()));
            remote::manage(app);
            menu::install(app)?;
            if let Some(window) = app.get_webview_window("main") {
                webview::enable_webrtc(&window)?;
                settings::track_full_screen(&window);
                if full_screen {
                    window.set_fullscreen(true)?;
                }
            }
            host_controls::app_ready()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            update::fake_update,
            update::check_update,
            update::install_update,
            update::set_auto_update,
            settings::get_settings,
            settings::save_frigate_url,
            settings::set_full_screen,
            settings::save_layout,
            settings::save_wall_options,
            settings::save_dynamic_wall,
            settings::set_update_channel,
            frigate::test_frigate,
            frigate::frigate_cameras,
            host_controls::host_controls_status,
            host_controls::test_host_controls,
            host_controls::enable_host_controls,
            host_controls::disable_host_controls,
            host_controls::set_host_reboot,
            host_controls::authorise_host_reboot,
            mqtt::test_mqtt,
            mqtt::save_mqtt,
            mqtt::report_wall_state,
            mqtt::report_tile_problem,
            playback::report_playback,
            mqtt::camera_activity,
            remote::remote_access,
            remote::save_remote_access,
            security::security_agent,
            security::save_security_agent,
            security::test_security_gotify,
            security::test_security_ai,
            security::security_past_incidents,
            security::try_security_incident,
            security::security_on_this_computer,
            security::security_reports,
            security::security_report,
            security::export_security_report,
            security::delete_security_report,
            security::analyse_recent_events,
            security::test_security_mail,
            security::try_security_report,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Ruru");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(version: &str) -> tauri::PackageInfo {
        tauri::PackageInfo {
            name: "Ruru".into(),
            version: version.parse().unwrap(),
            authors: "",
            description: "",
            crate_name: "ruru",
        }
    }

    #[test]
    fn the_version_is_the_one_a_release_stamps_not_the_crate_s() {
        assert_eq!(app_version(&package("0.7.3")), "0.7.3");
        assert_eq!(app_version(&package("1.0.0-rc.1")), "1.0.0-rc.1");
    }

    #[test]
    fn app_info_serialises_as_the_page_expects() {
        let info = AppInfo {
            name: "Ruru".into(),
            version: app_version(&package("0.7.3")),
            security_agent: false,
        };
        assert_eq!(
            serde_json::to_value(info).unwrap(),
            serde_json::json!({ "name": "Ruru", "version": "0.7.3", "securityAgent": false })
        );
    }
}
