import type { Assessment, IncidentDetail, IncidentEvent, IncidentItem, IncidentPicture, Verdict } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { LEVELS } from "../settings/securityText";
import { dateValue } from "./times";

/** A threat level to filter by. "unknown" is **Not assessed**. */
export type ThreatFilter = NonNullable<Assessment["threat"]> | "unknown";

/** What the list is narrowed to. Empty or null for everything. */
export interface Filter {
  text: string;
  threat: ThreatFilter | null;
  camera: string;
  /** As a date field has it: "2026-01-21". */
  date: string;
  /** Only those without an answer. */
  waiting: boolean;
}

export const NO_FILTER: Filter = { text: "", threat: null, camera: "", date: "", waiting: false };

/** The threat filters in the order they are offered. */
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

export const VERDICTS: Record<Verdict, string> = { confirmed: "Confirmed", dismissed: "Dismissed" };

export function cameraNames(cameras: string[]): string {
  return cameras.map(cameraLabel).join(", ");
}

/** Whether the owner has yet to answer. A report on recent events asks for none. */
export function waits(item: IncidentItem): boolean {
  return !item.recent && item.response === null;
}

/** The incidents that match everything chosen in `filter`. */
export function matching(items: IncidentItem[], filter: Filter): IncidentItem[] {
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (filter.waiting && !waits(item)) return false;
    if (filter.threat && (item.threat ?? "unknown") !== filter.threat) return false;
    if (filter.camera && !item.cameras.includes(filter.camera)) return false;
    // One that ran past midnight belongs to both days.
    if (filter.date && (filter.date < dateValue(item.started) || filter.date > dateValue(item.ended ?? Date.now() / 1000))) return false;
    const text = [item.title, item.summary, cameraNames(item.cameras), levelLabel(item.threat)].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Every camera in `items`, by the name people see. */
export function camerasIn(items: IncidentItem[]): string[] {
  return [...new Set(items.flatMap((item) => item.cameras))].sort((a, b) => cameraLabel(a).localeCompare(cameraLabel(b)));
}

/* The addresses of an incident's files, which src-tauri/src/remote/files.rs reads (`Wanted`). */

export function pictureAddress(id: string, token: string): string {
  return `/files/${id}/${token}.jpg`;
}

/** The clip of `event`. `play` tells one playing from the next, for an event that goes on. */
export function clipAddress(id: string, event: IncidentEvent, play: number): string {
  return `/files/${id}/clip-${event.at}-${play}-${encodeURIComponent(event.camera)}.mp4`;
}

/**
 * What tells one playing of `event` from another: when its clip ends, which is
 * now for one that goes on.
 */
export function playOf(event: IncidentEvent, ended: number | null): number {
  return event.until ?? ended ?? Math.floor(Date.now() / 1000);
}

export function reportAddress(id: string): string {
  return `/files/${id}/report.html`;
}

/** One line of an incident's timeline. */
export interface Entry {
  at: number;
  kind: "event" | "assessment" | "response" | "end";
  /** Its place among those of its kind. */
  index: number;
}

export const CONFIDENCE = { low: "not very confident", medium: "fairly confident", high: "very confident" };

/** An event and its camera: "Person, Front gate". */
export function eventText({ what, camera }: IncidentEvent): string {
  return camera ? `${what}, ${cameraLabel(camera)}` : what;
}

/** What happened, in order: events, assessments, answers and the end. */
export function timeline(incident: IncidentDetail): Entry[] {
  const all = (kind: Entry["kind"], items: { at: number }[]): Entry[] => items.map(({ at }, index) => ({ at, kind, index }));
  const entries = [...all("event", incident.events), ...all("assessment", incident.assessments), ...all("response", incident.responses)];
  if (incident.ended !== null && !incident.recent) entries.push({ at: incident.ended, kind: "end", index: 0 });
  // Stable, so what comes first above stays first within a second.
  return entries.sort((a, b) => a.at - b.at);
}

/** Each event's number, which counts them in the order they began. */
export function eventNumbers(events: IncidentEvent[]): number[] {
  const ordered = events.map((_, index) => index).sort((a, b) => events[a].at - events[b].at);
  return events.map((_, index) => ordered.indexOf(index) + 1);
}

/** The event whose clip goes with `picture`: one on its camera at that moment, or else the nearest. Null when no event has a clip. */
export function eventFor(events: IncidentEvent[], picture: IncidentPicture | undefined): number | null {
  let best: number | null = null;
  let distance = Infinity;
  events.forEach((event, index) => {
    if (!event.camera) return;
    const at = picture?.at ?? event.at;
    const away = Math.max(event.at - at, at - (event.until ?? Infinity), 0);
    // Another camera's comes only when this one has none.
    const total = away + (picture && picture.camera !== event.camera ? 1e9 : 0);
    if (total < distance) {
      best = index;
      distance = total;
    }
  });
  return best;
}
