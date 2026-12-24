import type { IncidentAlarm, IncidentItem } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { lasting } from "../app/times";
import type { Words } from "../ui/names";

const SENSOR_NOT_KNOWN = "Sensor not known";

export interface Cause {
  alarm: boolean;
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

export function rang(item: IncidentItem): boolean {
  return item.startedBy.kind === "alarm" || laterAlarms(item).length > 0;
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
  if (startedBy.kind === "alarm") return { alarm: true, words: sensorWords(startedBy.sensors) ?? { names: ["Alarm"] }, later };
  if (startedBy.kind === "recent") return { alarm: false, words: { names: ["Recent events"] }, later };
  const camera = startedBy.camera ?? cameras[0];
  return { alarm: false, words: { names: [camera ? cameraLabel(camera) : "No camera"] }, later };
}

export function namesIn(items: IncidentItem[]): string[] {
  const sensors = items.flatMap(({ startedBy, alarms }) => [startedBy.sensors, ...alarms.map((alarm) => alarm.sensors)]).flatMap((list) => list ?? []);
  return [...new Set([...items.flatMap(({ cameras }) => cameras.map(cameraLabel)), ...sensors.map(({ name }) => name)])].sort();
}
