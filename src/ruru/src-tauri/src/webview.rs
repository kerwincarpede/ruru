#[cfg(target_os = "linux")]
pub fn enable_webrtc(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_webrtc(true);
            settings.set_enable_media_stream(true);
        }
    })
}

#[cfg(not(target_os = "linux"))]
pub fn enable_webrtc(_window: &tauri::WebviewWindow) -> tauri::Result<()> {
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
const DMABUF_SINK_DISABLED: &str = "WEBKIT_GST_DMABUF_SINK_DISABLED";

#[cfg(any(target_os = "linux", test))]
fn video_sink_override(current: Option<&std::ffi::OsStr>) -> Option<(&'static str, &'static str)> {
    current.is_none().then_some((DMABUF_SINK_DISABLED, "1"))
}

#[cfg(target_os = "linux")]
pub fn prepare_environment() {
    if let Some((key, value)) =
        video_sink_override(std::env::var_os(DMABUF_SINK_DISABLED).as_deref())
    {
        unsafe { std::env::set_var(key, value) };
    }
}

#[cfg(not(target_os = "linux"))]
pub fn prepare_environment() {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn turns_off_the_dmabuf_video_sink_unless_the_user_chose() {
        assert_eq!(
            video_sink_override(None),
            Some(("WEBKIT_GST_DMABUF_SINK_DISABLED", "1"))
        );
        assert_eq!(video_sink_override(Some(OsStr::new("0"))), None);
        assert_eq!(video_sink_override(Some(OsStr::new(""))), None);
    }
}
