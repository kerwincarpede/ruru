import type { IncidentItem } from "../app/api";
import { waits } from "./incidentData";

export const counted = (number: number, one: string, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;

const harmless = (item: IncidentItem) => item.threat === "none" || item.threat === "low";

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
