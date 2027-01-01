use std::path::Path;

use tauri::utils::{config::BundleType, platform::bundle_type};

const DNF: &str = "/usr/bin/dnf";

#[tauri::command]
pub fn decoder_command() -> Option<&'static str> {
    command_for(bundle_type()?, Path::new(DNF).exists())
}

fn command_for(bundle: BundleType, dnf: bool) -> Option<&'static str> {
    match bundle {
        BundleType::Deb => Some("sudo apt install gstreamer1.0-libav"),
        BundleType::Rpm if dnf => Some("sudo dnf install gstreamer1-plugin-openh264"),
        BundleType::Rpm => Some("sudo zypper install gstreamer-plugins-bad"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_package_that_decodes_h264_on_each_system() {
        for (bundle, dnf, package) in [
            (BundleType::Deb, false, "gstreamer1.0-libav"),
            (BundleType::Rpm, true, "gstreamer1-plugin-openh264"),
            (BundleType::Rpm, false, "gstreamer-plugins-bad"),
        ] {
            let command = command_for(bundle, dnf).unwrap();
            assert!(command.ends_with(&format!(" install {package}")));
        }
        assert_eq!(command_for(BundleType::AppImage, true), None);
    }

    #[test]
    fn the_installers_recommend_the_packages_the_commands_install() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.linux.conf.json")).unwrap();
        let linux = &config["bundle"]["linux"];
        for (bundle, dnf, format) in [
            (BundleType::Deb, false, "deb"),
            (BundleType::Rpm, true, "rpm"),
            (BundleType::Rpm, false, "rpm"),
        ] {
            let package = command_for(bundle, dnf).unwrap().rsplit(' ').next();
            let recommends = linux[format]["recommends"].as_array().unwrap();
            assert!(recommends.iter().any(|name| name.as_str() == package));
            assert!(linux[format]["depends"].is_null());
        }
    }
}
