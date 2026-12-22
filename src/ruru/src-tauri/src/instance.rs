use tauri::{AppHandle, Manager, Runtime, plugin::TauriPlugin};

const MAIN_WINDOW: &str = "main";

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri_plugin_single_instance::init(|app, _args, _cwd| show_running(app))
}

fn show_running<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let shown = window
        .show()
        .and_then(|()| window.unminimize())
        .and_then(|()| window.set_focus());
    if let Err(err) = shown {
        eprintln!("Ruru: could not bring the running copy to the front: {err}");
    }
}
