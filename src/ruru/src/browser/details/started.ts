import type { IncidentAlarm, IncidentItem } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { laterAlarms } from "../cause";

export interface Cause {
  name: string;
  line: string;
  alarm: boolean;
}

export interface Causes {
  causes: Cause[];
  mode: string | null;
}

const MODES: Record<NonNullable<IncidentAlarm["mode"]>, string> = {
  off: "Alarm was off",
  home: "Armed home",
  away: "Armed away",
  night: "Armed night",
  vacation: "Armed vacation",
  custom: "Armed custom",
};

function alarmOf({ at, mode, sensors }: IncidentAlarm, later: boolean): Causes {
  const when = (time: number) => `${later ? " later, at " : " at "}${exactClock(time)}`;
  const names = [...new Set((sensors ?? []).map(({ name }) => name))];
  const known = names.map((name) => {
    const times = sensors!.filter((sensor) => sensor.name === name).map((sensor) => sensor.at);
    return { name, line: `Set off the alarm${when(Math.min(...times))}`, alarm: true };
  });
  const unknown = { name: sensors === null ? "Alarm" : "Sensor not known", line: `${sensors === null ? "Went off" : "The alarm went off"}${when(at)}`, alarm: true };
  return { causes: known.length > 0 ? known : [unknown], mode: mode && MODES[mode] };
}

export function causesOf(item: IncidentItem): Causes[] {
  const { startedBy, started, cameras } = item;
  const later = laterAlarms(item).map((alarm) => alarmOf(alarm, true));
  if (startedBy.kind === "alarm") return once([alarmOf({ at: started, mode: startedBy.mode, sensors: startedBy.sensors }, false), ...later]);
  const camera = startedBy.kind === "camera" ? (startedBy.camera ?? cameras[0]) : null;
  if (later.length === 0) return [];
  return once([...(camera ? [{ causes: [{ name: cameraLabel(camera), line: `Started it at ${exactClock(started)}`, alarm: false }], mode: null }] : []), ...later]);
}

function once(all: Causes[]): Causes[] {
  return all.map(({ causes, mode }, index) => ({ causes, mode: mode === all[index + 1]?.mode ? null : mode }));
}
