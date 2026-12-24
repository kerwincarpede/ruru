import type { IncidentDetail, IncidentItem } from "../../app/api";
import type { OwlMood } from "../../app/Owl";
import { cameraLabel } from "../../app/frigate";
import { clock, dayName, midnight } from "../../app/times";
import { laterAlarms, rang, sensorWords } from "../cause";
import { live, toCheck } from "../checks";
import { byUrgency, clearable, urgency } from "../triage";
import { whole, type Words } from "../../ui/names";

const LATELY = 12;
const EVENTS = 6;
const EARLIER = 10;
const SAME = 2;
const DAY = 86_400;
const HOUR = 3600;

const DATE = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const YEAR = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function dayWords(at: number, now: number): string {
  const day = dayName(at, now);
  if (day === "Today" || day === "Yesterday") return day;
  const sameYear = new Date(at * 1000).getFullYear() === new Date(now * 1000).getFullYear();
  return (sameYear ? DATE : YEAR).format(at * 1000).replace(",", "");
}

export const when = (at: number, now: number) => `${dayWords(at, now)} ${clock(at)}`;

function inWords(at: number, now: number): string {
  return when(at, now).replace("Today ", "").replace("Yesterday", "yesterday");
}

export interface Front {
  live: IncidentItem[];
  check: IncidentItem[];
  wait: IncidentItem[];
}

export function sorted(items: IncidentItem[]): Front {
  const weight = (item: IncidentItem) => (item.response === null ? 100 : 0) + (rang(item) ? 50 : 0) + urgency(item);
  return {
    live: items.filter(live).sort((a, b) => weight(b) - weight(a) || b.started - a.started),
    check: byUrgency(items).filter(toCheck),
    wait: items.filter(clearable),
  };
}

export function shown(items: IncidentItem[], check: IncidentItem[]): { main: IncidentItem | null; lately: IncidentItem[] } {
  const main = check[0] ?? items[0] ?? null;
  return { main, lately: items.filter((item) => item !== main).slice(0, LATELY) };
}

export interface Known {
  check: number;
  agent: boolean;
  watching: boolean;
  wrong: boolean;
  told: boolean;
  reached: boolean;
}

export function greeting({ check, agent, watching, wrong, told, reached }: Known): { title: string; mood: OwlMood } {
  if (check > 0) return { title: check === 1 ? "One to check" : `${check} to check`, mood: wrong || !reached || (told && !watching) ? "puzzled" : "awake" };
  if (!reached) return { title: "Out of reach", mood: "puzzled" };
  if (wrong) return { title: "Ruru needs attention", mood: "puzzled" };
  if (!told) return { title: "Checking on Ruru", mood: "searching" };
  if (!agent) return { title: "Ruru is running", mood: "awake" };
  return watching ? { title: "All quiet", mood: "scanning" } : { title: "Nobody is watching", mood: "puzzled" };
}

export function lastSeen(items: IncidentItem[], watching: boolean, now: number): string {
  const last = items.find((item) => !item.recent);
  if (!last) return "No incidents yet";
  return `${watching ? "Nothing new since" : "The last one was"} ${inWords(last.ended ?? last.started, now)}`;
}

export interface Mark {
  id: string;
  at: number;
  alarm: boolean;
}

const share = (at: number, now: number) => Math.min(100, Math.max(0, ((at - midnight(now)) / DAY) * 100));

export function today(items: IncidentItem[], now: number): { marks: Mark[]; now: number; words: string } {
  const start = midnight(now);
  const marks = items.filter(({ started }) => started >= start).map((item) => ({ id: item.id, at: share(item.started, now), alarm: rang(item) }));
  return { marks, now: share(now, now), words: marks.length === 0 ? "Quiet today" : `${marks.length} incident${marks.length === 1 ? "" : "s"} today` };
}

export interface Heard {
  title: Words;
  about: string;
  since: number;
  alarm: boolean;
}

export function heard(item: IncidentItem): Heard {
  const { startedBy, title, cameras, started } = item;
  const latest = laterAlarms(item).at(-1);
  const alarm = rang(item);
  const sensors = startedBy.kind === "alarm" ? startedBy.sensors : (latest?.sensors ?? null);
  const words = alarm ? sensorWords(sensors) : null;
  const camera = startedBy.camera ?? cameras[0];
  const named = words ?? (!alarm && camera ? { names: [cameraLabel(camera)] } : null);
  const places = cameras.map(cameraLabel).join(", ");
  return { title: named ?? { names: [title] }, about: named ? title : places, since: startedBy.kind === "alarm" ? started : (latest?.at ?? started), alarm };
}

export function sinceThen(seconds: number): string {
  const all = Math.max(0, Math.round(seconds));
  const two = (part: number) => String(part).padStart(2, "0");
  const hours = Math.floor(all / HOUR);
  const minutes = Math.floor(all / 60) % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(all % 60)} ago` : `${minutes}:${two(all % 60)} ago`;
}

export interface Shot {
  token: string | null;
  camera: string;
  at: number;
}

export function shotsOf(item: IncidentItem, detail: IncidentDetail | null): { newest: Shot | null; earlier: Shot[] } {
  const all: Shot[] = detail ? detail.pictures : item.moments.map((moment) => ({ ...moment, token: null }));
  const [newest = null, ...earlier] = [...all].sort((a, b) => b.at - a.at);
  return { newest, earlier: earlier.slice(0, EARLIER) };
}

export interface Happened {
  at: number;
  what: string;
  where: string;
  now: boolean;
  alarm: boolean;
}

export function happened(item: IncidentItem, detail: IncidentDetail | null): Happened[] {
  const alarms = laterAlarms(item).map(({ at, sensors }) => {
    const words = sensorWords(sensors);
    return { at, what: "Alarm", where: words ? whole(words) : "", now: false, alarm: true };
  });
  const told = (at: number) => item.alarms.some((alarm) => Math.abs(alarm.at - at) <= SAME);
  const events = (detail?.events ?? []).filter(({ camera, at }) => camera !== "" || !told(at)).map(({ at, until, camera, what }) => ({ at, what, where: camera && cameraLabel(camera), now: camera !== "" && until === null, alarm: false }));
  return [...alarms, ...events].sort((a, b) => b.at - a.at).slice(0, EVENTS);
}
