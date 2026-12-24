import type { AppInfo, RuruStatus, Settings } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { dateValue } from "../../app/times";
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
  brief: string;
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

const isOn = (state: string | undefined) => state !== undefined && state.startsWith("armed");

function ajar({ house }: RuruStatus): Row[] {
  const open = house?.doors.filter((door) => door.open) ?? [];
  if (open.length === 0 || !isOn(house?.alarm?.state)) return [];
  return [{ name: open.length === 1 ? open[0].name : `${open.length} doors`, value: "Open while the alarm is on", problem: true }];
}

function briefly(status: RuruStatus): string {
  const { house } = status;
  const open = house?.doors.filter((door) => door.open) ?? [];
  const shut = house && house.doors.length > 0 && house.doors.every((door) => door.open === false) ? "doors closed" : null;
  const doors = open.length > 1 ? `${open.length} doors open` : open.length === 1 ? `${open[0].name} open` : shut;
  const alarm = house?.alarm ? (ALARM[house.alarm.state] ?? "Armed") : null;
  const said = [alarm, ajar(status).length === 0 && doors].filter(Boolean).join(", ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

function lost(status: RuruStatus): Row[] {
  const down = wallPlays(status) ? status.wall.problems : [];
  if (down.length === 0) return [];
  return [{ name: down.length === 1 ? `${cameraLabel(down[0])} camera` : `${down.length} cameras`, value: "Not playing", problem: true, to: WALL }];
}

function cameras(status: RuruStatus | null, now: number): HouseTile {
  const tile = { key: "cameras", icon: "camera" as const, to: WALL };
  if (!status) return { ...tile, value: WAITING, about: "Cameras" };
  const { wall } = status;
  const count = `${wall.cameras} camera${wall.cameras === 1 ? "" : "s"}`;
  if (!wall.reported) return { ...tile, value: "No picture yet", about: "The wall has no cameras yet" };
  if (!wall.streams) return { ...tile, value: "Not showing", about: "The wall’s streams are stopped" };
  if (!wall.shown) return { ...tile, value: "Not showing", about: "Ruru’s window is hidden" };
  const down = wall.problems.length;
  if (down > 0) return { ...tile, value: `${down} not playing`, about: `Of ${count}`, wrong: true };
  const back = wall.recovered.filter(({ at }) => at.some((time) => dateValue(time) === dateValue(now)));
  const about = back.length === 0 ? count : `${back.length === 1 ? cameraLabel(back[0].camera) : back.length} reconnected`;
  return { ...tile, value: wall.cameras === 0 ? "None on the wall" : "All playing", about };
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
  const rest = [cameras(status, now), info.securityAgent ? agent(status) : homeAssistant(status), ruru(status, settings, info, release)];
  const kept = [...rest].sort((a, b) => weight(b) - weight(a)).slice(0, TILES - first.length);
  return {
    tiles: [...first, ...rest.filter((tile) => kept.includes(tile))],
    brief: status ? briefly(status) : "",
    problems: status ? [...ajar(status), ...rows.filter(({ problem, to }) => problem && to), ...lost(status)] : [],
  };
}

export const wrongIn = ({ problems }: House) => problems.length > 0;
