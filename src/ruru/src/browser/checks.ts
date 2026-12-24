import type { IncidentItem } from "../app/api";
import { rang } from "./cause";

export type Kind = "all" | "alarm" | "check";

export const KINDS: { value: Kind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "alarm", label: "Alarm" },
  { value: "check", label: "To check" },
];

const open = (item: IncidentItem) => !item.recent && item.response === null;
const harmless = (item: IncidentItem) => item.threat === "none" || item.threat === "low";

export function live(item: IncidentItem): boolean {
  return item.ended === null;
}

export function toCheck(item: IncidentItem): boolean {
  return open(item) && (live(item) || !harmless(item));
}

export function canWait(item: IncidentItem): boolean {
  return open(item) && !live(item) && harmless(item);
}

export function ofKind(kind: Kind, item: IncidentItem): boolean {
  if (kind === "all") return true;
  return kind === "alarm" ? rang(item) : toCheck(item);
}
