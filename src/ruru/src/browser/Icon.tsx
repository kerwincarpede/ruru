import Drawn, { type IconName as Drawing } from "../ui/Icon";

const DRAWINGS = {
  home: "home",
  incidents: "siren",
  wall: "wall",
  settings: "settings",
  camera: "camera",
  play: "play",
  pause: "pause",
  stop: "close",
  through: "skip-forward",
  previous: "chevron-left",
  next: "chevron-right",
  full: "full-screen",
  more: "more",
  close: "close",
  minus: "minus",
  plus: "plus",
  concern: "flag",
  tick: "check",
} satisfies Record<string, Drawing>;

export type IconName = keyof typeof DRAWINGS;

const SOLID: IconName[] = ["play", "pause"];

export default function Icon({ name }: { name: IconName }) {
  return <Drawn name={DRAWINGS[name]} solid={SOLID.includes(name)} />;
}
