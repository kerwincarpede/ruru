import { HOME, INCIDENTS, SETTINGS, WALL, type Section } from "./address";
import type { IconName } from "./Icon";

export const SECTIONS: { section: Section; title: string; icon: IconName }[] = [
  { section: HOME, title: "Home", icon: "home" },
  { section: INCIDENTS, title: "Incidents", icon: "incidents" },
  { section: WALL, title: "Wall", icon: "wall" },
  { section: SETTINGS, title: "Settings", icon: "settings" },
];
