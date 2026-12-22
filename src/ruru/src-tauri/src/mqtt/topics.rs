pub const ROOT: &str = "ruru";

pub fn object_id(name: &str) -> String {
    let id: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    if id.is_empty() { "_".into() } else { id }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Topics {
    device_id: String,
    discovery_prefix: String,
}

impl Topics {
    pub fn new(device_id: &str, discovery_prefix: &str) -> Self {
        Self {
            device_id: object_id(device_id),
            discovery_prefix: discovery_prefix.trim_matches('/').to_string(),
        }
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub(crate) fn own(&self, rest: &str) -> String {
        format!("{ROOT}/{}/{rest}", self.device_id)
    }

    pub fn availability(&self) -> String {
        self.own("availability")
    }

    pub fn state(&self) -> String {
        self.own("state")
    }

    pub fn problem(&self, camera: &str) -> String {
        self.own(&format!("problem/{}", object_id(camera)))
    }

    pub fn update(&self) -> String {
        self.own("update")
    }

    pub fn display(&self) -> String {
        self.own("display")
    }

    pub fn command(&self, name: &str) -> String {
        self.own(&format!("command/{name}"))
    }

    pub fn commands(&self) -> String {
        self.command("+")
    }

    pub fn command_name<'a>(&self, topic: &'a str) -> Option<&'a str> {
        topic
            .strip_prefix(ROOT)?
            .strip_prefix('/')?
            .strip_prefix(self.device_id.as_str())?
            .strip_prefix("/command/")
            .filter(|name| !name.is_empty() && !name.contains('/'))
    }

    pub fn discovery(&self, component: &str, object: &str) -> String {
        format!(
            "{}/{component}/{}/{}/config",
            self.discovery_prefix,
            self.device_id,
            object_id(object)
        )
    }

    pub fn configs(&self, component: &str) -> String {
        format!(
            "{}/{component}/{}/+/config",
            self.discovery_prefix, self.device_id
        )
    }

    pub fn config_object<'a>(&self, topic: &'a str, component: &str) -> Option<&'a str> {
        let object = topic
            .strip_prefix(self.discovery_prefix.as_str())?
            .strip_prefix('/')?
            .strip_prefix(component)?
            .strip_prefix('/')?
            .strip_prefix(self.device_id.as_str())?
            .strip_prefix('/')?
            .strip_suffix("/config")?;
        (!object.is_empty() && !object.contains('/')).then_some(object)
    }

    pub fn home_assistant_status(&self) -> String {
        format!("{}/status", self.discovery_prefix)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topics_sit_under_ruru_and_the_device_id() {
        let topics = Topics::new("0123456789ab", "homeassistant");
        assert_eq!(topics.availability(), "ruru/0123456789ab/availability");
        assert_eq!(topics.state(), "ruru/0123456789ab/state");
        assert_eq!(
            topics.problem("front_door"),
            "ruru/0123456789ab/problem/front_door"
        );
        assert_eq!(topics.home_assistant_status(), "homeassistant/status");
        assert_eq!(topics.update(), "ruru/0123456789ab/update");
        assert_eq!(topics.display(), "ruru/0123456789ab/display");
        assert_eq!(
            topics.command("maximise"),
            "ruru/0123456789ab/command/maximise"
        );
        assert_eq!(topics.commands(), "ruru/0123456789ab/command/+");
    }

    #[test]
    fn only_this_install_s_command_topics_carry_commands() {
        let topics = Topics::new("0123456789ab", "homeassistant");
        assert_eq!(
            topics.command_name("ruru/0123456789ab/command/restore"),
            Some("restore")
        );
        for other in [
            "ruru/ba9876543210/command/restore",
            "ruru/0123456789ab/command/",
            "ruru/0123456789ab/command/a/b",
            "ruru/0123456789ab/state",
            "ruru/0123456789abc/command/restore",
            "frigate/garage/motion",
        ] {
            assert_eq!(topics.command_name(other), None, "{other}");
        }
    }

    #[test]
    fn discovery_sits_under_its_prefix_component_device_and_object() {
        let topics = Topics::new("0123456789ab", "/ha/");
        assert_eq!(
            topics.discovery("binary_sensor", "front_door_problem"),
            "ha/binary_sensor/0123456789ab/front_door_problem/config"
        );
    }

    #[test]
    fn config_topics_give_back_their_object() {
        let topics = Topics::new("0123456789ab", "homeassistant");
        assert_eq!(
            topics.configs("binary_sensor"),
            "homeassistant/binary_sensor/0123456789ab/+/config"
        );
        let topic = topics.discovery("binary_sensor", "garage_problem");
        assert_eq!(
            topics.config_object(&topic, "binary_sensor"),
            Some("garage_problem")
        );
        for other in [
            "homeassistant/sensor/0123456789ab/version/config",
            "homeassistant/binary_sensor/ffffffffffff/garage/config",
            "homeassistant/binary_sensor/0123456789ab/a/b/config",
            "homeassistant/binary_sensor/0123456789ab//config",
            "homeassistant/status",
        ] {
            assert_eq!(
                topics.config_object(other, "binary_sensor"),
                None,
                "{other}"
            );
        }
    }

    #[test]
    fn names_are_made_safe_for_topics_and_object_ids() {
        assert_eq!(object_id("Front_Door-2"), "front_door-2");
        assert_eq!(object_id("a/b+c#d e"), "a_b_c_d_e");
        assert_eq!(object_id("café"), "caf_");
        assert_eq!(object_id(""), "_");
        let topics = Topics::new("x", "homeassistant");
        assert_eq!(topics.problem("yard/#"), "ruru/x/problem/yard__");
    }
}
