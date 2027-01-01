import type { IncidentDetail, IncidentEvent, IncidentItem } from "../../app/api";
import type { IconName } from "../../ui/Icon";
import { live } from "../checks";
import { during } from "../incidentData";
import { pictureKey } from "./pictures";
import { momentsOf, spanOf, type Moment, type Place, type Shot } from "./place";

const NEAR = 3;
const MARGIN = 8;
const LEAST_QUIET = 100;
const MOST_QUIET = 600;
const QUIET_PART = 0.3;
const FOLDED = 0.07;
const BACK = 2;

const KINDS: [RegExp, IconName][] = [
  [/\b(dogs?|cats?|fox(es)?)\b/i, "dog"],
  [/\bbirds?\b/i, "bird"],
  [/\b(person|people|adults?|child(ren)?|man|men|wom[ae]n|someone|somebody|visitors?|intruders?|figures?)\b/i, "person"],
  [/\b(cars?|trucks?|vans?|vehicles?|bus(es)?|(motor)?bikes?|motorcycles?|scooters?|bakkies?)\b/i, "car"],
];

const DENIED = /\b(no|not|without|nobody|nothing)\b[^,.;]*/gi;

export function iconFor(what: string): IconName {
  const said = what.replace(DENIED, "");
  const found = KINDS.flatMap(([words, icon]) => {
    const at = said.search(words);
    return at < 0 ? [] : [{ at, icon }];
  });
  return found.sort((a, b) => a.at - b.at)[0]?.icon ?? "activity";
}

const known = new WeakMap<IncidentItem, Moment[]>();

export function momentsIn(item: IncidentItem, detail: IncidentDetail | null): Moment[] {
  const from = detail ?? item;
  const already = known.get(from);
  if (already) return already;
  const moments = momentsOf(from, detail);
  known.set(from, moments);
  return moments;
}

export function eventAt(events: IncidentEvent[], shot: { camera: string; at: number }): number | null {
  const index = events.findIndex(({ at, until, camera }) => camera !== "" && camera === shot.camera && shot.at >= at - NEAR && shot.at <= (until ?? Infinity) + NEAR);
  return index < 0 ? null : index;
}

export function pictureOf({ pictures, picture }: IncidentDetail, event: IncidentEvent): string | null {
  const taken = pictures.filter((shot) => during(event, shot)).map(({ token }) => token);
  if (picture !== null && taken.includes(picture)) return picture;
  return taken[Math.floor(taken.length / 2)] ?? null;
}

export function cameraShot(moments: Moment[], camera: string, at: number): Shot | null {
  let best: Shot | null = null;
  for (const { shots } of moments) for (const shot of shots) if (shot.camera === camera && (!best || Math.abs(shot.at - at) < Math.abs(best.at - at))) best = shot;
  return best;
}

type Known = (id: string) => IncidentDetail | null;

function* onward({ incidents, item, detail, index, camera }: Pick<Place, "incidents" | "item" | "detail" | "index" | "camera">, way: 1 | -1, detailOf: Known): Generator<string> {
  if (!item) return;
  const best = ({ shots, best }: Moment) => shots.find((shot) => shot.camera === camera) ?? best;
  const own = momentsIn(item, detail);
  for (let at = index + way; at >= 0 && at < own.length; at += way) {
    const { token } = best(own[at]);
    if (token) yield pictureKey(item.id, token);
  }
  const place = incidents.findIndex(({ id }) => id === item.id);
  for (let at = place - way; place >= 0 && at >= 0 && at < incidents.length; at -= way) {
    const next = incidents[at];
    const read = detailOf(next.id);
    if (!read) {
      if (next.picture) yield pictureKey(next.id, next.picture);
      continue;
    }
    const moments = momentsIn(next, read);
    for (const { best: shot } of way === 1 ? moments : [...moments].reverse()) if (shot.token) yield pictureKey(next.id, shot.token);
  }
}

function take(from: Generator<string>, most: number): string[] {
  const taken: string[] = [];
  for (const one of from) {
    if (taken.length >= most) break;
    taken.push(one);
  }
  return taken;
}

export function ahead(place: Place, way: 1 | -1, most: number, detailOf: Known): string[] {
  const { item, poster } = place;
  if (!item) return [];
  const now = poster ? [pictureKey(item.id, poster)] : [];
  const front = take(onward(place, way, detailOf), most);
  const back = take(onward(place, way === 1 ? -1 : 1, detailOf), Math.max(BACK, Math.floor(most / 3)));
  return [...now, ...front.slice(0, 3), ...back.slice(0, BACK), ...front.slice(3), ...back.slice(BACK)];
}

export function unread(place: Place, way: 1 | -1, most: number, detailOf: Known): string[] {
  const { incidents, item } = place;
  const at = incidents.findIndex(({ id }) => id === item?.id);
  if (at < 0) return [];
  const steps = Array.from({ length: most }, (_, n) => n + 1);
  const order = steps.flatMap((step) => (step <= 2 ? [at - way * step, at + way * step] : [at - way * step]));
  return order.flatMap((index) => (incidents[index] && !detailOf(incidents[index].id) ? [incidents[index].id] : []));
}

export interface Stretch {
  from: number;
  to: number;
  quiet: boolean;
  start: number;
  width: number;
}

export interface Track {
  stretches: Stretch[];
  part: (at: number) => number;
  at: (part: number) => number;
}

const between = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));

export function trackOf(item: IncidentItem, detail: IncidentDetail | null, now = Date.now() / 1000): Track {
  const { from, to } = spanOf(item, detail, now);
  const going = live(item);
  const spells = [
    ...(detail?.events ?? []).map(({ at, until, camera }): [number, number] => [at, until ?? (camera && going ? to : at)]),
    ...(detail?.pictures ?? item.moments).map(({ at }): [number, number] => [at, at]),
  ].sort((a, b) => a[0] - b[0]);
  const busy = spells.reduce((sum, [start, end]) => sum + end - start, 0);
  const least = between(busy * QUIET_PART, LEAST_QUIET, MOST_QUIET);
  const parts: { from: number; to: number; quiet: boolean }[] = [];
  let at = from;
  let start = from;
  const rest = (until: number) => {
    if (until - at <= least) return;
    const [begin, end] = [at === from ? from : at + MARGIN, until === to ? to : until - MARGIN];
    if (begin > start) parts.push({ from: start, to: begin, quiet: false });
    parts.push({ from: begin, to: end, quiet: true });
    start = end;
  };
  for (const [begin, end] of spells) {
    rest(begin);
    at = Math.max(at, end);
  }
  rest(to);
  if (start < to || parts.length === 0) parts.push({ from: start, to, quiet: false });
  const quiet = parts.filter((part) => part.quiet).length;
  const folded = quiet === parts.length ? 1 / quiet : Math.min(FOLDED, 0.5 / Math.max(1, quiet));
  const seconds = Math.max(1, parts.reduce((sum, part) => sum + (part.quiet ? 0 : part.to - part.from), 0));
  let left = 0;
  const stretches = parts.map((part): Stretch => {
    const width = part.quiet ? folded : ((part.to - part.from) / seconds) * (1 - folded * quiet);
    left += width;
    return { ...part, start: left - width, width };
  });
  const last = stretches[stretches.length - 1];
  return {
    stretches,
    part: (time) => {
      const part = stretches.find((stretch) => time <= stretch.to) ?? last;
      return between(part.start + between((time - part.from) / (part.to - part.from || 1), 0, 1) * part.width, 0, 1);
    },
    at: (place) => {
      const part = stretches.find((stretch) => place <= stretch.start + stretch.width) ?? last;
      return part.from + between((place - part.start) / (part.width || 1), 0, 1) * (part.to - part.from);
    },
  };
}
