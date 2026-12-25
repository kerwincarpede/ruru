import type { IncidentDetail } from "../../app/api";
import type { Place } from "../incidents/place";
import { stepAt } from "./diagram";

const NEAR = 3;

export function eventNow(detail: IncidentDetail, { item, clip, time: chosen, shot, footage }: Place): number {
  if (item?.id !== detail.id) return -1;
  if (clip !== null) return clip;
  const time = footage ? (footage.now?.at ?? null) : chosen;
  const from = footage ? footage.now?.camera : shot?.camera;
  if (time === null) return -1;
  const end = detail.ended ?? Infinity;
  let best = -1;
  detail.events.forEach(({ at, until, camera }, index) => {
    if (camera && from && camera !== from) return;
    if (time < at - NEAR || time > (until ?? (camera ? end : at)) + NEAR) return;
    if (best < 0 || Math.abs(time - at) < Math.abs(time - detail.events[best].at)) best = index;
  });
  return best;
}

export function stepNow(detail: IncidentDetail, { item, time: chosen, shot, footage }: Place): number {
  const time = footage ? (footage.now?.at ?? null) : chosen;
  const steps = detail.report?.diagram?.steps ?? [];
  if (item?.id !== detail.id || time === null) return -1;
  return stepAt(steps, time, footage ? null : (shot?.token ?? null)) ?? -1;
}
