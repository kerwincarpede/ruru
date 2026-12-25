import type { IncidentAlarm, IncidentItem } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import type { IconName } from "../../ui/Icon";
import { askedByAlarm, laterAlarms, sawIn } from "../cause";

export interface Cause {
  name: string;
  line: string;
  icon: IconName;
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
    return { name, line: `Set off the alarm${when(Math.min(...times))}`, icon: "siren" as const, alarm: true };
  });
  const unknown = { name: sensors === null ? "Alarm" : "Sensor not known", line: `${sensors === null ? "Went off" : "The alarm went off"}${when(at)}`, icon: "siren" as const, alarm: true };
  return { causes: known.length > 0 ? known : [unknown], mode: mode && MODES[mode] };
}

export function causesOf(item: IncidentItem): Causes[] {
  const { startedBy, started } = item;
  const later = laterAlarms(item).map((alarm) => alarmOf(alarm, true));
  if (startedBy.kind === "alarm") return once([alarmOf({ at: started, mode: startedBy.mode, sensors: startedBy.sensors }, false), ...later]);
  const opening = openingOf(item);
  return once([...(opening ? [{ causes: [opening], mode: null }] : []), ...later]);
}

function openingOf(item: IncidentItem): Cause | null {
  const { startedBy, started, cameras } = item;
  if (startedBy.kind === "request" && startedBy.what) {
    const alarm = askedByAlarm(item);
    return { name: startedBy.what, line: `Home Assistant asked at ${exactClock(started)}`, icon: alarm ? "siren" : "home", alarm };
  }
  const camera = startedBy.kind === "camera" ? (startedBy.camera ?? cameras[0]) : null;
  if (!camera) return null;
  const saw = sawIn(item);
  return { name: cameraLabel(camera), line: `${saw ? `${saw[0].toUpperCase()}${saw.slice(1)}, started` : "Started"} it at ${exactClock(started)}`, icon: "camera", alarm: false };
}

function once(all: Causes[]): Causes[] {
  return all.map(({ causes, mode }, index) => ({ causes, mode: mode === all[index + 1]?.mode ? null : mode }));
}
