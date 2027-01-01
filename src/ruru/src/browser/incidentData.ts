import type { Assessment, IncidentDetail, IncidentEvent, IncidentItem, Verdict } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { LEVELS } from "../settings/securityText";

export type ThreatFilter = NonNullable<Assessment["threat"]> | "unknown";

export const THREATS: { threat: ThreatFilter; label: string }[] = [
  { threat: "high", label: "High" },
  { threat: "medium", label: "Medium" },
  { threat: "low", label: "Low" },
  { threat: "none", label: "No threat" },
  { threat: "unknown", label: "Not assessed" },
];

export function levelLabel(threat: Assessment["threat"]): string {
  return threat ? LEVELS[threat] : "Not assessed";
}

export const VERDICTS: Record<Verdict, string> = { confirmed: "Real concern", dismissed: "All fine" };

export function cameraNames(cameras: string[]): string {
  return cameras.map(cameraLabel).join(", ");
}

export function waits(item: IncidentItem): boolean {
  return !item.recent && item.response === null;
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean);

export function marked(text: string, sought: string): { text: string; found: boolean }[] {
  const words = wordsOf(sought).sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  if (words.length === 0 || lower.length !== text.length) return [{ text, found: false }];
  const parts: { text: string; found: boolean }[] = [];
  let plain = 0;
  let at = 0;
  while (at < text.length) {
    const word = words.find((one) => lower.startsWith(one, at));
    if (!word) {
      at += 1;
      continue;
    }
    if (at > plain) parts.push({ text: text.slice(plain, at), found: false });
    parts.push({ text: text.slice(at, at + word.length), found: true });
    at += word.length;
    plain = at;
  }
  if (plain < text.length) parts.push({ text: text.slice(plain), found: false });
  return parts;
}

export function pictureAddress(id: string, token: string): string {
  return `/files/${id}/${token}.jpg`;
}

const SAVED_AFTER = 65;
const ONE_TRY = 10;

const isSaved = (over: number) => Date.now() / 1000 >= over + SAVED_AFTER;

export function clipAddress(id: string, event: IncidentEvent, over: number): string {
  const play = isSaved(over) ? over : Math.floor(Date.now() / 1000 / ONE_TRY);
  return `/files/${id}/clip-${event.at}-${play}-${encodeURIComponent(event.camera)}.mp4`;
}

export function playOf(event: IncidentEvent, ended: number | null): number {
  return event.until ?? ended ?? Math.floor(Date.now() / 1000);
}

export function clipsOf({ events }: IncidentDetail): number[] {
  return events.flatMap(({ camera }, index) => (camera ? [index] : [])).sort((a, b) => events[a].at - events[b].at);
}

const CLIP_EDGES = 10;
const LONGEST_CLIP = 300;

export function clipLength({ at }: IncidentEvent, over: number): number {
  return Math.min(over - at + CLIP_EDGES, LONGEST_CLIP);
}

const NEAR = 3;

export function during({ at, until, camera }: IncidentEvent, shot: { camera: string; at: number }): boolean {
  return camera === shot.camera && shot.at >= at - NEAR && shot.at <= (until ?? Infinity) + NEAR;
}

export function placeOfClip(events: IncidentEvent[], clip: IncidentEvent): number {
  const begins = (event: IncidentEvent) => event.camera === clip.camera && event.at === clip.at;
  const same = events.findIndex((event) => begins(event) && event.until === clip.until);
  return same < 0 ? events.findIndex(begins) : same;
}

export function findClip(events: IncidentEvent[], clip: IncidentEvent): number {
  const same = placeOfClip(events, clip);
  return same < 0 ? events.findLastIndex((event) => during(event, clip)) : same;
}

export function eventKeys(events: IncidentEvent[]): string[] {
  const seen = new Map<string, number>();
  return events.map(({ at, camera }) => {
    const key = `${at} ${camera}`;
    const before = seen.get(key) ?? 0;
    seen.set(key, before + 1);
    return `${key} ${before}`;
  });
}

const CLIPS_AHEAD = 2;

export function clipsAfter(detail: IncidentDetail, clip: IncidentEvent): number[] {
  const clips = clipsOf(detail);
  const place = clips.indexOf(findClip(detail.events, clip));
  return place < 0 ? clips.filter((index) => detail.events[index].at > clip.at) : clips.slice(place + 1);
}

export function clipsAhead(detail: IncidentDetail, clip: IncidentEvent): string[] {
  return clipsAfter(detail, clip).slice(0, CLIPS_AHEAD).flatMap((index) => {
    const event = detail.events[index];
    const over = event.until ?? detail.ended;
    return over === null || !isSaved(over) ? [] : [clipAddress(detail.id, event, over)];
  });
}

export function reportAddress(id: string): string {
  return `/files/${id}/report.html`;
}

export interface Entry {
  at: number;
  kind: "event" | "assessment" | "response" | "end";
  index: number;
}

export function eventText({ what, camera }: IncidentEvent): string {
  return camera ? `${what}, ${cameraLabel(camera)}` : what;
}

export function timeline(incident: IncidentDetail): Entry[] {
  const all = (kind: Entry["kind"], items: { at: number }[]): Entry[] => items.map(({ at }, index) => ({ at, kind, index }));
  const entries = [...all("event", incident.events), ...all("assessment", incident.assessments), ...all("response", incident.responses)];
  if (incident.ended !== null && !incident.recent) entries.push({ at: incident.ended, kind: "end", index: 0 });
  return entries.sort((a, b) => a.at - b.at);
}

export function eventNumbers(events: IncidentEvent[]): number[] {
  const ordered = events.map((_, index) => index).sort((a, b) => events[a].at - events[b].at);
  return events.map((_, index) => ordered.indexOf(index) + 1);
}

