import type { IncidentItem } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { dateValue, midnight } from "../../app/times";
import { causeOf } from "../cause";
import { ofKind, type Kind } from "../checks";
import { cameraNames, levelLabel, THREATS, type ThreatFilter } from "../incidentData";
import { dayWords } from "../home/front";
import { whole } from "../../ui/names";

export const ANYTHING = "any";

export interface Wanted {
  kind: Kind;
  text: string;
  threat: ThreatFilter | typeof ANYTHING;
  camera: string;
  day: string;
}

export const ALL: Wanted = { kind: "all", text: "", threat: ANYTHING, camera: ANYTHING, day: ANYTHING };

export interface Option {
  value: string;
  label: string;
}

export const THREAT_OPTIONS: { value: Wanted["threat"]; label: string }[] = [{ value: ANYTHING, label: "Any threat" }, ...THREATS.map(({ threat, label }) => ({ value: threat, label }))];

const missing = (options: Option[], value: string, name: (value: string) => string): Option[] => (value === ANYTHING || options.some((option) => option.value === value) ? options : [...options, { value, label: name(value) }]);

export function cameraOptions(items: IncidentItem[], chosen: string): Option[] {
  const cameras = [...new Set(items.flatMap((item) => item.cameras))].map((camera) => ({ value: camera, label: cameraLabel(camera) }));
  return [{ value: ANYTHING, label: "Any camera" }, ...missing(cameras, chosen, cameraLabel).sort((a, b) => a.label.localeCompare(b.label))];
}

export function dayOptions(items: IncidentItem[], chosen: string, now: number): Option[] {
  const days = new Map<string, string>();
  for (const { started, ended } of items) {
    const last = ended ?? now;
    for (let day = midnight(started); day <= last; day = midnight(day, 1)) {
      const value = dateValue(day);
      if (!days.has(value)) days.set(value, dayWords(day, now));
    }
  }
  const options = [...days].map(([value, label]) => ({ value, label }));
  return [{ value: ANYTHING, label: "Any day" }, ...missing(options, chosen, (day) => dayWords(new Date(`${day}T12:00`).getTime() / 1000, now)).sort((a, b) => b.value.localeCompare(a.value))];
}

export const chosenIn = ({ threat, camera, day }: Wanted) => [threat, camera, day].filter((value) => value !== ANYTHING).length;

export const narrowed = (wanted: Wanted) => wanted.kind !== "all" || wanted.text.trim() !== "" || chosenIn(wanted) > 0;

function wordsIn(item: IncidentItem, now: number): string {
  const { words, later } = causeOf(item);
  return [item.title, item.summary, cameraNames(item.cameras), levelLabel(item.threat), dayWords(item.started, now), ...[words, ...later].map(whole)].join(" ").toLowerCase();
}

export function found(items: IncidentItem[], wanted: Wanted, now: number, stays: (item: IncidentItem) => boolean = () => false): IncidentItem[] {
  const { kind, text, threat, camera, day } = wanted;
  const sought = text.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (!ofKind(kind, item) && !(kind === "check" && stays(item))) return false;
    if (threat !== ANYTHING && (item.threat ?? "unknown") !== threat) return false;
    if (camera !== ANYTHING && !item.cameras.includes(camera)) return false;
    if (day !== ANYTHING && (day < dateValue(item.started) || day > dateValue(item.ended ?? now))) return false;
    if (sought.length === 0) return true;
    const words = wordsIn(item, now);
    return sought.every((word) => words.includes(word));
  });
}

export function byDay(items: IncidentItem[], now: number): { day: string; items: IncidentItem[] }[] {
  const days: { day: string; items: IncidentItem[] }[] = [];
  for (const item of items) {
    const day = dayWords(item.started, now);
    const last = days.at(-1);
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}
