import type { IncidentAlarm, IncidentItem } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { lasting } from "../app/times";
import type { IconName } from "../ui/Icon";
import type { Words } from "../ui/names";

const ALARM = /\balarm\b/i;
const SENSOR_NOT_KNOWN = "Sensor not known";

export interface Cause {
  alarm: boolean;
  icon: IconName;
  saw?: string;
  words: Words;
  later: Words[];
}

export function sensorWords(sensors: IncidentAlarm["sensors"]): Words | null {
  if (sensors === null) return null;
  const names = [...new Set(sensors.map(({ name }) => name))];
  if (names.length === 0) return { names: [SENSOR_NOT_KNOWN] };
  return names.length < 3 ? { names } : { names: names.slice(0, 1), after: ` and ${names.length - 1} more` };
}

const said = (sensors: IncidentAlarm["sensors"]) => JSON.stringify(sensorWords(sensors));

export function laterAlarms({ started, startedBy, alarms }: IncidentItem): IncidentAlarm[] {
  const first = said(startedBy.sensors);
  const opening = ({ at, sensors }: IncidentAlarm) => startedBy.kind === "alarm" && at - started <= 1 && said(sensors) === first;
  return alarms.filter((alarm) => !opening(alarm)).sort((a, b) => a.at - b.at);
}

export function askedByAlarm({ startedBy: { kind, what } }: IncidentItem): boolean {
  return kind === "request" && ALARM.test(what ?? "");
}

export function sawIn({ startedBy: { kind, what } }: IncidentItem): string | null {
  return kind === "camera" && what ? what.toLowerCase().split(", ").join(" and ") : null;
}

export function rang(item: IncidentItem): boolean {
  return item.startedBy.kind === "alarm" || askedByAlarm(item) || laterAlarms(item).length > 0;
}

function after(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s later`;
  return `${lasting(Math.round(seconds / 60) * 60)} later`;
}

export function causeOf(item: IncidentItem): Cause {
  const { startedBy, started, cameras } = item;
  const later = laterAlarms(item).map(({ at, sensors }) => {
    const when = `Alarm ${after(at - started)}`;
    const words = sensorWords(sensors);
    return words ? { ...words, before: `${when}: ` } : { names: [when] };
  });
  if (startedBy.kind === "alarm") return { alarm: true, icon: "siren", words: sensorWords(startedBy.sensors) ?? { names: ["Alarm"] }, later };
  if (startedBy.kind === "recent") return { alarm: false, icon: "camera", words: { names: ["Recent events"] }, later };
  if (startedBy.kind === "request" && startedBy.what) return { alarm: askedByAlarm(item), icon: askedByAlarm(item) ? "siren" : "home", words: { names: [startedBy.what] }, later };
  const camera = startedBy.camera ?? cameras[0];
  return { alarm: false, icon: "camera", saw: sawIn(item) ?? undefined, words: { names: [camera ? cameraLabel(camera) : "No camera"] }, later };
}

export function namesIn(items: IncidentItem[]): string[] {
  const sensors = items.flatMap(({ startedBy, alarms }) => [startedBy.sensors, ...alarms.map((alarm) => alarm.sensors)]).flatMap((list) => list ?? []);
  return [...new Set([...items.flatMap(({ cameras }) => cameras.map(cameraLabel)), ...sensors.map(({ name }) => name)])].sort();
}
