import type { AgentHealth, AppInfo, RuruStatus, Settings, UpdateChannel } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { versionLabel } from "../app/updates";
import { settingsAddress, WALL } from "./address";
import { dateValue } from "./times";

/** What an update check found, and when. */
export interface Release {
  channel: UpdateChannel;
  /** The version running then. After an update the check says nothing. */
  installed: string;
  /** In milliseconds since 1970. */
  at: number;
  /** The newer version, null when there is none, or undefined when the check failed. */
  version: string | null | undefined;
}

/** One line under Status. */
export interface Row {
  name: string;
  value: string;
  /** Something is wrong that someone should look at. */
  problem?: boolean;
  /** Where to change it. */
  to?: string;
}

const count = (number: number, one: string) => (number === 1 ? `1 ${one}` : `${number} ${one}s`);

/** How long something has been running: "Up 14 hours". */
export function uptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "Just started";
  if (minutes < 60) return `Up ${count(minutes, "minute")}`;
  const hours = Math.floor(minutes / 60);
  return `Up ${hours < 48 ? count(hours, "hour") : count(Math.floor(hours / 24), "day")}`;
}

/** The wall shows its cameras live, so its tiles say how they are. */
export function wallPlays({ wall }: RuruStatus): boolean {
  return wall.reported && wall.shown && wall.streams;
}

/** Below the heading: "11 cameras on the wall", or why none are showing. */
export function camerasOnWall({ wall }: RuruStatus): string {
  if (!wall.reported) return "The wall has no cameras yet";
  if (!wall.streams) return "The wall’s streams are stopped, so no camera is showing";
  if (!wall.shown) return "Ruru’s window is hidden, so no camera is showing";
  return `${count(wall.cameras, "camera")} on the wall`;
}

function agentRow(agent: AgentHealth): Row {
  const row = { name: "Security agent", to: settingsAddress("security-agent") };
  if (!agent.enabled) return { ...row, value: "Off" };
  if (agent.message) return { ...row, value: agent.message, problem: true };
  if (!agent.running) return { ...row, value: "Not running", problem: true };
  if (!agent.connected) return { ...row, value: "Not connected to the broker", problem: true };
  return { ...row, value: agent.analysis ? "Watching" : "On, but not starting on alerts" };
}

/** How each part of Ruru is doing. `reachable` is whether Frigate answers. */
export function statusRows(status: RuruStatus, settings: Settings, info: AppInfo, reachable: boolean, release: Release | null, now = Date.now() / 1000): Row[] {
  const { wall } = status;
  const rows: Row[] = [];
  const frigate = settingsAddress("frigate");
  if (!settings.frigateUrl) rows.push({ name: "Frigate", value: "Not set up", problem: true, to: frigate });
  else if (!reachable) rows.push({ name: "Frigate", value: "Can’t connect", problem: true, to: frigate });

  let state = uptime(status.up);
  if (!wall.reported) state = "Waiting for cameras";
  else if (!wall.streams) state = "Streams stopped";
  else if (!wall.shown) state = "Window hidden";
  rows.push({ name: "Wall", value: state, to: WALL });
  if (status.agent) rows.push(agentRow(status.agent));

  const troubled = wallPlays(status) ? wall.problems : [];
  for (const camera of troubled) rows.push({ name: `${cameraLabel(camera)} camera`, value: "Not playing", problem: true });
  for (const { camera, at } of wall.recovered) {
    const today = at.filter((time) => dateValue(time) === dateValue(now)).length;
    if (today === 0 || troubled.includes(camera)) continue;
    rows.push({ name: `${cameraLabel(camera)} camera`, value: `Reconnected ${today === 1 ? "once" : `${today} times`} today` });
  }

  const homeAssistant = { name: "Home Assistant", to: settingsAddress("home-assistant") };
  if (status.homeAssistant === null) rows.push({ ...homeAssistant, value: "Off" });
  else if (status.homeAssistant) rows.push({ ...homeAssistant, value: "Connected" });
  else rows.push({ ...homeAssistant, value: "Not connected", problem: true });

  let update = "Checking for updates…";
  if (release) {
    if (release.version === undefined) update = "Couldn’t check for updates";
    else update = release.version ? `${release.version} is ready to install` : "Up to date";
  }
  rows.push({ name: versionLabel({ ...info, version: status.version }, settings.updateChannel), value: update, to: settingsAddress("updates") });
  return rows;
}
