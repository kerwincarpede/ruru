import type { IncidentItem } from "../app/api";
import { lastDay } from "./bands";
import { waits } from "./incidentData";

export const counted = (number: number, one: string, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;

export const harmless = (item: IncidentItem) => item.threat === "none" || item.threat === "low";

export const clearable = (item: IncidentItem) => waits(item) && harmless(item) && item.ended !== null && item.doing === null;

const GOING = { high: 8, medium: 7, unknown: 6, low: 4, none: 3 };
const OVER = { high: 5, medium: 2, unknown: 2, low: 1, none: 0 };

export function urgency(item: IncidentItem): number {
  return (item.ended === null ? GOING : OVER)[item.threat ?? "unknown"];
}

export function byUrgency(items: IncidentItem[]): IncidentItem[] {
  return items.filter(waits).sort((a, b) => urgency(b) - urgency(a) || b.started - a.started);
}

export interface Headline {
  title: string;
  text: string;
  urgent: boolean;
  calm: boolean;
}

function lately(items: IncidentItem[], now: number): string {
  const day = lastDay(items, now).filter((item) => !item.recent);
  const going = day.filter((item) => item.ended === null).length;
  if (going > 0) return `${counted(going, "incident is", "incidents are")} still going on, already answered.`;
  if (day.length === 0) return "Nothing has happened in the last 24 hours.";
  return `${counted(day.length, "incident")} in the last 24 hours, ${day.length === 1 ? "answered" : "all answered"}.`;
}

export function headline(items: IncidentItem[], now: number): Headline {
  const waiting = items.filter(waits);
  const going = waiting.filter((item) => item.ended === null).length;
  const serious = waiting.filter((item) => item.ended !== null && !harmless(item)).length;
  if (going > 0) {
    const others = waiting.length - going;
    return { title: "Something is happening now", text: others > 0 ? `${counted(others, "other incident waits", "other incidents wait")} for your answer.` : "Nothing else is waiting for you.", urgent: true, calm: false };
  }
  if (serious > 0) {
    const rest = waiting.length - serious;
    return { title: serious === 1 ? "1 thing needs you" : `${serious} things need you`, text: rest > 0 ? `${counted(rest, "more looks", "more look")} harmless.` : "Nothing else is waiting for you.", urgent: true, calm: false };
  }
  if (waiting.length > 0) return { title: "All quiet", text: `${counted(waiting.length, "harmless incident waits", "harmless incidents wait")} for your answer.`, urgent: false, calm: false };
  return { title: "All quiet", text: items.length > 0 ? `Nothing needs you. ${lately(items, now)}` : "There have been no incidents yet. They appear here when the security agent finds one.", urgent: false, calm: true };
}

export function tally(items: IncidentItem[]): string {
  const parts = [counted(items.length, "incident")];
  for (const threat of ["high", "medium"] as const) {
    const found = items.filter((item) => item.threat === threat).length;
    if (found > 0) parts.push(`${found} ${threat}`);
  }
  const waiting = items.filter(waits).length;
  if (waiting > 0) parts.push(`${waiting} to answer`);
  return parts.join(", ");
}

export interface Run {
  items: IncidentItem[];
  folded: boolean;
}

const FOLD = 3;

export function runs(items: IncidentItem[], stays: (item: IncidentItem) => boolean): Run[] {
  const found: Run[] = [];
  const dull = (item: IncidentItem) => harmless(item) && item.response === "dismissed" && item.ended !== null && item.doing === null && !stays(item);
  for (const item of items) {
    const folded = dull(item);
    const last = found[found.length - 1];
    if (last && last.folded === folded) last.items.push(item);
    else found.push({ items: [item], folded });
  }
  return found.map((run) => (run.folded && run.items.length < FOLD ? { ...run, folded: false } : run));
}

