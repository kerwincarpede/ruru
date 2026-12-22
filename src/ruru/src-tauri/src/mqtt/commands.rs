use serde::Serialize;

pub const EVENT: &str = "wall-command";

pub const MAXIMISE: &str = "maximise";
pub const RESTORE: &str = "restore";
pub const FULL_SCREEN: &str = "full_screen";
pub const STREAMS: &str = "streams";
pub const DYNAMIC_WALL: &str = "dynamic_wall";
pub const CHECK_FOR_UPDATES: &str = "check_for_updates";
pub const INSTALL: &str = "install";
pub const DISPLAY: &str = "display";

pub const NONE: &str = "none";
pub const PRESS: &str = "PRESS";
pub const INSTALL_PAYLOAD: &str = "INSTALL";

const MAX_PAYLOAD: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WallCommand {
    Maximise { camera: String },
    Restore,
    FullScreen { on: bool },
    Streams { on: bool },
    DynamicWall { on: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Wall(WallCommand),
    CheckForUpdates,
    Install,
    Display { on: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    Unknown(String),
    Unreadable,
    NotOnWall(String),
    NotOnOrOff(String),
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unknown(name) => write!(f, "there is no {name:?} command"),
            Self::Unreadable => f.write_str("the payload is not short text"),
            Self::NotOnWall(camera) => write!(f, "{camera:?} is not on the wall"),
            Self::NotOnOrOff(payload) => write!(f, "a switch takes ON or OFF, not {payload:?}"),
        }
    }
}

pub fn parse(name: &str, payload: &[u8], cameras: &[String]) -> Result<Command, Refused> {
    if payload.len() > MAX_PAYLOAD {
        return Err(Refused::Unreadable);
    }
    let payload = std::str::from_utf8(payload)
        .map_err(|_| Refused::Unreadable)?
        .trim();
    let on_wall = |camera: &str| {
        if cameras.iter().any(|name| name == camera) {
            Ok(camera.to_string())
        } else {
            Err(Refused::NotOnWall(camera.to_string()))
        }
    };
    let on_or_off = || match payload.to_ascii_uppercase().as_str() {
        "ON" => Ok(true),
        "OFF" => Ok(false),
        _ => Err(Refused::NotOnOrOff(payload.to_string())),
    };
    let command = match name {
        MAXIMISE if payload.eq_ignore_ascii_case(NONE) => WallCommand::Restore,
        MAXIMISE => WallCommand::Maximise {
            camera: on_wall(payload)?,
        },
        RESTORE => WallCommand::Restore,
        FULL_SCREEN => WallCommand::FullScreen { on: on_or_off()? },
        STREAMS => WallCommand::Streams { on: on_or_off()? },
        DYNAMIC_WALL => WallCommand::DynamicWall { on: on_or_off()? },
        CHECK_FOR_UPDATES => return Ok(Command::CheckForUpdates),
        INSTALL => return Ok(Command::Install),
        DISPLAY => return Ok(Command::Display { on: on_or_off()? }),
        other => return Err(Refused::Unknown(other.to_string())),
    };
    Ok(Command::Wall(command))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cameras() -> Vec<String> {
        vec!["front_door".into(), "garage".into()]
    }

    fn wall(name: &str, payload: &str) -> Result<Command, Refused> {
        parse(name, payload.as_bytes(), &cameras())
    }

    #[test]
    fn the_select_maximises_a_camera_on_the_wall_or_restores() {
        assert_eq!(
            wall("maximise", "garage"),
            Ok(Command::Wall(WallCommand::Maximise {
                camera: "garage".into()
            }))
        );
        assert_eq!(
            wall("maximise", "none"),
            Ok(Command::Wall(WallCommand::Restore))
        );
        assert_eq!(
            wall("maximise", "yard"),
            Err(Refused::NotOnWall("yard".into()))
        );
        assert_eq!(wall("maximise", ""), Err(Refused::NotOnWall(String::new())));
    }

    #[test]
    fn the_buttons_restore_check_for_updates_and_install() {
        assert_eq!(
            wall("restore", PRESS),
            Ok(Command::Wall(WallCommand::Restore))
        );
        assert_eq!(
            wall("check_for_updates", PRESS),
            Ok(Command::CheckForUpdates)
        );
        assert_eq!(wall("install", INSTALL_PAYLOAD), Ok(Command::Install));
        assert_eq!(
            wall("reconnect", "front_door"),
            Err(Refused::Unknown("reconnect".into()))
        );
    }

    #[test]
    fn the_switch_turns_full_screen_on_and_off() {
        assert_eq!(
            wall("full_screen", "ON"),
            Ok(Command::Wall(WallCommand::FullScreen { on: true }))
        );
        assert_eq!(
            wall("full_screen", " off "),
            Ok(Command::Wall(WallCommand::FullScreen { on: false }))
        );
        assert_eq!(
            wall("full_screen", "toggle"),
            Err(Refused::NotOnOrOff("toggle".into()))
        );
    }

    #[test]
    fn the_switch_stops_and_starts_the_streams() {
        assert_eq!(
            wall("streams", "OFF"),
            Ok(Command::Wall(WallCommand::Streams { on: false }))
        );
        assert_eq!(
            wall("streams", "on"),
            Ok(Command::Wall(WallCommand::Streams { on: true }))
        );
        assert_eq!(
            wall("streams", PRESS),
            Err(Refused::NotOnOrOff(PRESS.into()))
        );
    }

    #[test]
    fn the_switch_turns_the_dynamic_wall_on_and_off() {
        assert_eq!(
            wall("dynamic_wall", "ON"),
            Ok(Command::Wall(WallCommand::DynamicWall { on: true }))
        );
        assert_eq!(
            wall("dynamic_wall", "off\n"),
            Ok(Command::Wall(WallCommand::DynamicWall { on: false }))
        );
        assert_eq!(
            wall("dynamic_wall", "1"),
            Err(Refused::NotOnOrOff("1".into()))
        );
    }

    #[test]
    fn the_switch_turns_the_display_off_and_on() {
        assert_eq!(wall("display", "OFF"), Ok(Command::Display { on: false }));
        assert_eq!(wall("display", " on"), Ok(Command::Display { on: true }));
        assert_eq!(
            wall("display", "PRESS"),
            Err(Refused::NotOnOrOff("PRESS".into()))
        );
    }

    #[test]
    fn unknown_commands_and_unreadable_payloads_are_refused() {
        assert_eq!(
            wall("shutdown", PRESS),
            Err(Refused::Unknown("shutdown".into()))
        );
        assert_eq!(
            parse("maximise", &[0xff, 0xfe], &cameras()),
            Err(Refused::Unreadable)
        );
        assert_eq!(
            parse(
                "maximise",
                "g".repeat(MAX_PAYLOAD + 1).as_bytes(),
                &cameras()
            ),
            Err(Refused::Unreadable)
        );
        assert!(
            Refused::NotOnWall("yard".into())
                .to_string()
                .contains("not on the wall")
        );
    }

    #[test]
    fn commands_reach_the_page_tagged_by_kind() {
        let json = |command: WallCommand| serde_json::to_value(command).unwrap();
        assert_eq!(
            json(WallCommand::Maximise {
                camera: "garage".into()
            }),
            serde_json::json!({ "kind": "maximise", "camera": "garage" })
        );
        assert_eq!(
            json(WallCommand::Restore),
            serde_json::json!({ "kind": "restore" })
        );
        assert_eq!(
            json(WallCommand::FullScreen { on: true }),
            serde_json::json!({ "kind": "fullScreen", "on": true })
        );
        assert_eq!(
            json(WallCommand::Streams { on: false }),
            serde_json::json!({ "kind": "streams", "on": false })
        );
        assert_eq!(
            json(WallCommand::DynamicWall { on: true }),
            serde_json::json!({ "kind": "dynamicWall", "on": true })
        );
    }
}
