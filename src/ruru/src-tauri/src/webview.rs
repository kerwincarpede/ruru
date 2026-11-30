//! Webview switches the camera wall needs.
//!
//! WebKitGTK, Linux's webview, ships with WebRTC turned off, so Ruru turns
//! it on for its window. That only helps where WebKitGTK was built with
//! WebRTC: Ubuntu's and Debian's builds leave it out, and tiles there play
//! over MSE whatever this setting says. WebView2 and WKWebView have WebRTC on
//! already.

/// Turns on WebRTC (and the media stream API it builds on) in `window`'s
/// WebKitGTK webview.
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

/// WebRTC is already on outside Linux.
#[cfg(not(target_os = "linux"))]
pub fn enable_webrtc(_window: &tauri::WebviewWindow) -> tauri::Result<()> {
    Ok(())
}

/// WebKitGTK's switch for its DMABuf video sink. That sink hands the screen a
/// hardware decoder's frame without keeping it, so the decoder can write a
/// later frame into it while it is still shown: a tile flashes a frame from
/// about half a second ahead and then steps back (WebKit bug 253807). With
/// the switch set, WebKit uses its GL video sink, which keeps each frame until
/// it has been drawn, and the video still decodes on the GPU.
#[cfg(any(target_os = "linux", test))]
const DMABUF_SINK_DISABLED: &str = "WEBKIT_GST_DMABUF_SINK_DISABLED";

/// The variable to set before WebKitGTK starts, given its current value.
/// A value the user set, such as `0` to keep the DMABuf sink, stays.
#[cfg(any(target_os = "linux", test))]
fn video_sink_override(current: Option<&std::ffi::OsStr>) -> Option<(&'static str, &'static str)> {
    current.is_none().then_some((DMABUF_SINK_DISABLED, "1"))
}

/// Sets up the environment WebKitGTK reads when it starts. Call it before
/// anything else in the process starts a thread.
#[cfg(target_os = "linux")]
pub fn prepare_environment() {
    if let Some((key, value)) =
        video_sink_override(std::env::var_os(DMABUF_SINK_DISABLED).as_deref())
    {
        // SAFETY: `run` calls this first, before Tauri, GTK or any other thread starts.
        unsafe { std::env::set_var(key, value) };
    }
}

/// Only WebKitGTK needs its environment set up.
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
