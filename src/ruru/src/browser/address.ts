import { dateValue } from "../app/times";

export const HOME = "/";
export const WALL = "/wall";
export const SETTINGS = "/settings";
export const INCIDENTS = "/incidents";
export const GRID = "/incidents/all";
export const ACTIVITY = "/activity";
export const DEVICE = "/device";

export type SettingsPage = "frigate" | "home-assistant" | "host-controls" | "security-agent" | "appearance" | "people" | "remote-access" | "updates";

export const SETTINGS_PAGES: { page: SettingsPage; title: string }[] = [
  { page: "frigate", title: "Frigate" },
  { page: "home-assistant", title: "Home Assistant" },
  { page: "host-controls", title: "Host controls" },
  { page: "security-agent", title: "Security agent" },
  { page: "appearance", title: "Appearance" },
  { page: "people", title: "People" },
  { page: "remote-access", title: "Remote access" },
  { page: "updates", title: "Updates" },
];

const plain = (path: string) => (path.length > 1 ? path.replace(/\/$/, "") : path);

export function settingsAddress(page: SettingsPage): string {
  return `${SETTINGS}/${page}`;
}

export function settingsPageAt(path: string): SettingsPage | null {
  return SETTINGS_PAGES.find(({ page }) => plain(path) === settingsAddress(page))?.page ?? null;
}

export function incidentAddress(id: string): string {
  return `${INCIDENTS}/${id}`;
}

export function reportAddress(id: string): string {
  return `${INCIDENTS}/${id}/report`;
}

export function activityAddress(id: string): string {
  return `${ACTIVITY}/${id}`;
}

export function dayAddress(at?: number): string {
  return at === undefined ? `${ACTIVITY}/day` : `${ACTIVITY}/day/${dateValue(at)}`;
}

export type Page = "home" | "incidents" | "grid" | "wall";

export type Over = { kind: "settings"; page: SettingsPage | null } | { kind: "activity"; incident: string | null; day: string | null };

export interface Where {
  path: string;
  beneath: string;
  page: Page;
  incident: string | null;
  report: boolean;
  over: Over | null;
}

const INCIDENT = /^\/incidents\/([a-f0-9-]{1,40})(\/report)?$/;
const DAY = /^\/activity(?:\/day(?:\/(\d{4}-\d{2}-\d{2}))?)?$/;
const ACTIVE = /^\/activity\/([a-f0-9-]{1,40})$/;

export function overAt(path: string): Over | null {
  const at = plain(path);
  if (at === SETTINGS || at.startsWith(`${SETTINGS}/`)) return { kind: "settings", page: settingsPageAt(at) };
  const day = DAY.exec(at);
  if (day) return { kind: "activity", incident: null, day: day[1] ?? null };
  const active = ACTIVE.exec(at);
  return active && { kind: "activity", incident: active[1], day: null };
}

export function whereAt(path: string, kept: string | null = null): Where {
  const over = overAt(path);
  const active = over?.kind === "activity" ? over.incident : null;
  const beneath = plain(over ? (kept ?? (active ? incidentAddress(active) : HOME)) : path);
  const shown = INCIDENT.exec(beneath);
  let page: Page = "home";
  if (beneath === WALL) page = "wall";
  else if (beneath === GRID) page = "grid";
  else if (beneath === INCIDENTS || shown) page = "incidents";
  return { path, beneath, page, incident: shown?.[1] ?? null, report: shown?.[2] !== undefined, over };
}

export function incidentIn(path: string): string | null {
  const { over, incident } = whereAt(path);
  return over?.kind === "activity" ? over.incident : incident;
}
