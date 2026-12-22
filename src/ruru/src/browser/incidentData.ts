import type { Assessment, IncidentDetail, IncidentEvent, IncidentItem, IncidentPicture, Verdict } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { LEVELS } from "../settings/securityText";
import { dateValue } from "../app/times";

export type ThreatFilter = NonNullable<Assessment["threat"]> | "unknown";

export interface Filter {
  text: string;
  threat: ThreatFilter | null;
  camera: string;
  date: string;
  waiting: boolean;
}

export const NO_FILTER: Filter = { text: "", threat: null, camera: "", date: "", waiting: false };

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

export function nextWaiting(items: IncidentItem[], id: string): { next: IncidentItem | null; left: number } {
  const place = items.findIndex((item) => item.id === id);
  const others = [...items.slice(place + 1), ...items.slice(0, Math.max(0, place))].filter((item) => item.id !== id && waits(item));
  return { next: others[0] ?? null, left: others.length };
}

export function matching(items: IncidentItem[], filter: Filter): IncidentItem[] {
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (filter.waiting && !waits(item)) return false;
    if (filter.threat && (item.threat ?? "unknown") !== filter.threat) return false;
    if (filter.camera && !item.cameras.includes(filter.camera)) return false;
    if (filter.date && (filter.date < dateValue(item.started) || filter.date > dateValue(item.ended ?? Date.now() / 1000))) return false;
    const text = [item.title, item.summary, cameraNames(item.cameras), levelLabel(item.threat)].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function camerasIn(items: IncidentItem[]): string[] {
  return [...new Set(items.flatMap((item) => item.cameras))].sort((a, b) => cameraLabel(a).localeCompare(cameraLabel(b)));
}

export function pictureAddress(id: string, token: string): string {
  return `/files/${id}/${token}.jpg`;
}

export function clipAddress(id: string, event: IncidentEvent, play: number): string {
  return `/files/${id}/clip-${event.at}-${play}-${encodeURIComponent(event.camera)}.mp4`;
}

export function playOf(event: IncidentEvent, ended: number | null): number {
  return event.until ?? ended ?? Math.floor(Date.now() / 1000);
}

export function reportAddress(id: string): string {
  return `/files/${id}/report.html`;
}

export interface Entry {
  at: number;
  kind: "event" | "assessment" | "response" | "end";
  index: number;
}

export const CONFIDENCE = { low: "not very confident", medium: "fairly confident", high: "very confident" };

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

export function eventFor(events: IncidentEvent[], picture: IncidentPicture | undefined): number | null {
  let best: number | null = null;
  let distance = Infinity;
  events.forEach((event, index) => {
    if (!event.camera) return;
    const at = picture?.at ?? event.at;
    const away = Math.max(event.at - at, at - (event.until ?? Infinity), 0);
    const total = away + (picture && picture.camera !== event.camera ? 1e9 : 0);
    if (total < distance) {
      best = index;
      distance = total;
    }
  });
  return best;
}
