import type { IncidentItem } from "../app/api";
import { lastDay } from "./bands";
import { waits } from "./incidentData";

export const counted = (number: number, one: string, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;

export const harmless = (item: IncidentItem) => item.threat === "none" || item.threat === "low";

export const grave = (item: IncidentItem) => item.threat === "high";

export const SURE = "Mark a high threat as fine?";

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

export const stillGoing = (item: IncidentItem) => item.ended === null && !item.recent && item.response !== null;

function lately(items: IncidentItem[], now: number): string {
  const day = lastDay(items, now).filter((item) => !item.recent);
  if (day.length === 0) return "Nothing has happened in the last 24 hours.";
  return `${counted(day.length, "incident")} in the last 24 hours, ${day.length === 1 ? "answered" : "all answered"}.`;
}

function alsoWaiting(others: IncidentItem[]): string {
  const high = others.filter(grave).length;
  if (high === others.length) return `${counted(high, "high threat also waits", "high threats also wait")} for your answer.`;
  return `${counted(others.length, "other incident waits", "other incidents wait")} for your answer${high > 0 ? `, ${counted(high, "high threat")} among them` : ""}.`;
}

export function headline(items: IncidentItem[], now: number): Headline {
  const waiting = items.filter(waits);
  const others = waiting.filter((item) => item.ended !== null);
  const going = waiting.length - others.length;
  const serious = others.filter((item) => !harmless(item)).length;
  const still = items.filter(stillGoing).length;
  const alone = waiting.length === 1 ? "Nothing else is waiting for you." : "The most serious comes first.";
  if (going > 0) {
    return { title: going === 1 ? "Something is happening now" : `${going} things are happening now`, text: others.length > 0 ? alsoWaiting(others) : alone, urgent: true, calm: false };
  }
  if (serious > 0) {
    const rest = waiting.length - serious;
    const more = rest > 0 ? `${counted(rest, "more looks", "more look")} harmless.` : "";
    return { title: serious === 1 ? "1 thing needs you" : `${serious} things need you`, text: serious === 1 ? more || alone : `The most serious comes first. ${more}`.trim(), urgent: true, calm: false };
  }
  if (still > 0) {
    const answer = still === 1 ? "It already has an answer." : "They already have answers.";
    const rest = waiting.length > 0 ? `${counted(waiting.length, "harmless incident waits", "harmless incidents wait")} for yours.` : "Nothing else needs you.";
    return { title: still === 1 ? "Something is still going on" : `${still} things are still going on`, text: `${answer} ${rest}`, urgent: false, calm: false };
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

