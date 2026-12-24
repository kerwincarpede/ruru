import type { AppInfo, RuruStatus, Settings } from "../../app/api";
import { versionLabel } from "../../app/updates";
import type { IconName } from "../../ui/Icon";
import { settingsAddress, WALL } from "../address";
import { statusRows, wallPlays, type Release, type Row } from "../health";
import { inWords } from "./front";

export interface HouseTile {
  key: string;
  icon: IconName;
  value: string;
  about: string;
  to?: string;
  wrong?: boolean;
  news?: boolean;
}

export interface House {
  tiles: HouseTile[];
  cameras: Row[];
  problems: Row[];
}

const WAITING = "Checking";
const TILES = 3;
const ALARM: Record<string, string> = {
  disarmed: "Alarm off",
  armed_home: "Armed, home",
  armed_away: "Armed, away",
  armed_night: "Armed, night",
  armed_vacation: "Armed, holiday",
  arming: "Arming",
  pending: "Entry delay",
  triggered: "Alarm went off",
};

function home({ house }: RuruStatus, now: number): HouseTile[] {
  const tiles: HouseTile[] = [];
  if (house?.alarm) {
    const { state, since } = house.alarm;
    const icon = state === "disarmed" ? "shield" : state === "triggered" ? "siren" : "shield-check";
    tiles.push({ key: "alarm", icon, value: ALARM[state] ?? "Armed", about: `Since ${inWords(since, now)}` });
  }
  if (house && house.doors.length > 0) {
    const open = house.doors.filter((door) => door.open);
    const unknown = house.doors.filter((door) => door.open === null);
    const all = house.doors.length;
    const about = (doors: typeof open) => (doors.length === 1 ? doors[0].name : `Of ${all} doors`);
    const tile = { key: "doors", icon: "door-closed" as const };
    if (open.length > 0) tiles.push({ ...tile, icon: "door-open", value: `${open.length} open`, about: about(open) });
    else if (unknown.length > 0) tiles.push({ ...tile, value: `${unknown.length} not known`, about: about(unknown) });
    else tiles.push({ ...tile, value: "All closed", about: all === 1 ? house.doors[0].name : `${all} doors` });
  }
  return tiles;
}

function cameras(status: RuruStatus | null): HouseTile {
  const tile = { key: "cameras", icon: "camera" as const, to: WALL };
  if (!status) return { ...tile, value: WAITING, about: "Cameras" };
  const { wall } = status;
  const count = `${wall.cameras} camera${wall.cameras === 1 ? "" : "s"}`;
  if (!wall.reported) return { ...tile, value: "No picture yet", about: "The wall has no cameras yet" };
  if (!wall.streams) return { ...tile, value: "Not showing", about: "The wall’s streams are stopped" };
  if (!wall.shown) return { ...tile, value: "Not showing", about: "Ruru’s window is hidden" };
  const down = wall.problems.length;
  return down > 0 ? { ...tile, value: `${down} not playing`, about: `Of ${count}`, wrong: true } : { ...tile, value: wall.cameras === 0 ? "None on the wall" : "All playing", about: count };
}

function agent(status: RuruStatus | null): HouseTile {
  const tile = { key: "agent", icon: "eye" as const, about: "Security agent", to: settingsAddress("security-agent") };
  if (!status?.agent) return { ...tile, value: WAITING };
  const { enabled, running, connected, message, analysis } = status.agent;
  if (!enabled) return { ...tile, icon: "eye-off", value: "Off", wrong: true };
  if (message || !running || !connected) return { ...tile, icon: "eye-off", value: "Not working", wrong: true };
  return { ...tile, value: analysis ? "Watching" : "On", about: analysis ? tile.about : "Not starting on alerts" };
}

function homeAssistant(status: RuruStatus | null): HouseTile {
  const tile = { key: "home-assistant", icon: "plug" as const, about: "Home Assistant", to: settingsAddress("home-assistant") };
  if (!status) return { ...tile, value: WAITING };
  if (status.homeAssistant === null) return { ...tile, value: "Off" };
  return status.homeAssistant ? { ...tile, value: "Connected" } : { ...tile, value: "Not connected", wrong: true };
}

function ruru(status: RuruStatus | null, settings: Settings, info: AppInfo, release: Release | null): HouseTile {
  const tile = { key: "ruru", icon: "download" as const, about: versionLabel({ ...info, version: status?.version ?? info.version }, settings.updateChannel), to: settingsAddress("updates") };
  if (!release) return { ...tile, icon: "monitor", value: WAITING };
  if (release.version === undefined) return { ...tile, icon: "monitor", value: "Update not checked" };
  return release.version ? { ...tile, value: `${release.version} is ready`, news: true } : { ...tile, icon: "monitor", value: "Up to date" };
}

export function houseOf(status: RuruStatus | null, settings: Settings, info: AppInfo, reachable: boolean, release: Release | null, now: number): House {
  const rows = status ? statusRows(status, settings, info, reachable, release, now) : [];
  const first = status ? home(status, now) : [];
  const weight = ({ wrong, news }: HouseTile) => (wrong ? 2 : news ? 1 : 0);
  const rest = [cameras(status), info.securityAgent ? agent(status) : homeAssistant(status), ruru(status, settings, info, release)];
  const kept = [...rest].sort((a, b) => weight(b) - weight(a)).slice(0, TILES - first.length);
  return {
    tiles: [...first, ...rest.filter((tile) => kept.includes(tile))],
    cameras: rows.filter(({ to }) => !to),
    problems: rows.filter(({ problem, to }) => problem && to),
  };
}

export const wrongIn = (status: RuruStatus | null, { problems }: House) => problems.length > 0 || (status !== null && wallPlays(status) && status.wall.problems.length > 0);
