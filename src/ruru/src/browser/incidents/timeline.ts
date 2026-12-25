import type { IncidentDetail, IncidentItem } from "../../app/api";
import { dayName, lasting } from "../../app/times";
import { laterAlarms } from "../cause";
import { live } from "../checks";
import { momentsIn } from "./moments";
import { spanOf } from "./place";

const FIRST = 20;
const MARGIN = 10;
const TIGHT = 4;
const LOW = 330;
const SPARE = 22;
const DAY_GAP = 58;
const LEAST_GAP = 18;
const MOST_GAP = 54;
const HOUR = 3600;
const PER_PICTURE = 12;
const DENSE_GAP = 6;
const DENSE_QUIET = 22;
const DENSE_DAY = 30;
const LABEL = 14;
const UNDER_LABEL = 20;
const REST_AT = 0.36;

export interface Row {
  id: string;
  started: number;
  ended: number;
  times: number[];
  alarm: boolean;
  live: boolean;
  turned: number | null;
  picture: string | null;
}

export interface Point {
  row: number;
  moment: number;
  at: number;
  y: number;
  s: number;
}

export interface Box {
  y: number;
  height: number;
  card: number;
  label: number;
  from: number;
  to: number;
  red: number | null;
  ticks: number[];
}

export interface Gap {
  y: number;
  height: number;
  text: string | null;
  day: boolean;
}

export interface Laid {
  ids: string[];
  geometry: Geometry;
}

export interface Geometry {
  points: Point[];
  boxes: Box[];
  gaps: Gap[];
  rests: number[];
  height: number;
  view: number;
}

export const between = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));

export function rowOf(item: IncidentItem, detail: IncidentDetail | null, now: number): Row {
  const moments = momentsIn(item, detail);
  const { from, to } = spanOf(item, detail, now);
  const alarm = item.startedBy.kind === "alarm";
  const later = alarm ? undefined : laterAlarms(item)[0];
  return {
    id: item.id,
    started: item.started,
    ended: item.ended ?? now,
    times: moments.length > 0 ? moments.map(({ at }) => at) : [item.started],
    alarm,
    live: live(item),
    turned: later ? between((to - later.at) / (to - from), 0.12, 0.88) : null,
    picture: item.picture ?? (detail?.pictures[0]?.token ?? null),
  };
}

const marginOf = (view: number) => (view < LOW ? TIGHT : MARGIN);

function pairOf(cards: number[]): number {
  if (cards.length < 2) return cards[0] ?? 0;
  return Math.max(...cards.slice(1).map((card, index) => card + cards[index]));
}

export function tooTall(cards: number[], view: number): boolean {
  return view > 120 && pairOf(cards) + SPARE + marginOf(view) * 2 > view;
}

export function layOut(rows: Row[], cards: number[], view: number, now: number, dense = false): Geometry {
  const margin = marginOf(view);
  const room = between(view - pairOf(cards) - margin * 2, SPARE, DAY_GAP);
  const points: Point[] = [];
  const boxes: Box[] = [];
  const gaps: Gap[] = [];
  let y = Math.min(FIRST, margin + Math.max(0, (room - SPARE) / 2));
  let s = 0;
  rows.forEach((row, index) => {
    const newer = rows[index - 1];
    const day = dayName(row.started, now);
    if (newer) {
      const quiet = Math.max(0, newer.started - row.ended);
      const newDay = dayName(newer.started, now) !== day;
      const spaced = newDay ? DAY_GAP : between(10 + 9 * Math.log2(1 + quiet / 600), LEAST_GAP, MOST_GAP);
      const packed = newDay ? DENSE_DAY : quiet >= HOUR ? DENSE_QUIET : DENSE_GAP;
      const height = Math.round(Math.min(room, dense ? packed : spaced));
      const long = !newDay && quiet >= HOUR && height >= 20;
      gaps.push({ y, height, day: newDay, text: newDay ? day : long ? `${roundly(quiet)} quiet` : null });
      y += height;
    }
    const count = row.times.length;
    const card = cards[index] ?? 0;
    const height = dense ? card : Math.max(card, Math.min(count * PER_PICTURE + PER_PICTURE, view - margin * 2 - room - (cards[index + 1] ?? 0)));
    const edge = count > 1 ? 10 : height / 2;
    const step = count > 1 ? (height - 2 * edge) / (count - 1) : 0;
    const ticks: number[] = [];
    let last = y + UNDER_LABEL;
    for (let place = 0; place < count; place += 1) {
      const moment = count - 1 - place;
      const at = y + edge + place * step;
      const before = points[points.length - 1];
      if (before) s += place > 0 ? Math.max(step, PER_PICTURE) : Math.max(PER_PICTURE, at - before.y);
      points.push({ row: index, moment, at: row.times[moment], y: at, s });
      if (!dense && count > 1 && at > last + 4) {
        ticks.push(at);
        last = at;
      }
    }
    boxes.push({ y, height, card, label: y + LABEL, from: y + edge, to: y + edge + (count - 1) * step, red: row.turned === null ? null : row.turned * height, ticks });
    y += height;
  });
  const height = y + (view < LOW ? 8 : 24);
  const most = Math.max(0, height - view);
  const rests = boxes.map((box, index) => {
    const next = boxes[index + 1];
    const high = box.y - margin;
    const low = next ? next.y + next.card + margin - view : height - view;
    return between(between(box.y + Math.min(box.height, box.card) / 2 - view * REST_AT, Math.min(low, high), high), 0, most);
  });
  return { points, boxes, gaps, rests, height, view };
}

export const shortDay = (day: string) => day.replace(/^(\d+ \p{L}{3})\p{L}+/u, "$1");

export function roundly(seconds: number): string {
  if (seconds < HOUR) return lasting(Math.max(1, Math.round(seconds / 60)) * 60);
  const hours = Math.round(seconds / HOUR);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(seconds / (24 * HOUR))} days`;
}

type Along = "y" | "s" | "at";

export function along(points: Point[], value: number, from: "y" | "s", to: Along): number {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first) return 0;
  if (value <= first[from]) return first[to];
  if (value >= last[from]) return last[to];
  let low = 0;
  let high = points.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (points[middle][from] <= value) low = middle;
    else high = middle;
  }
  const [a, b] = [points[low], points[high]];
  return a[to] + (b[to] - a[to]) * ((value - a[from]) / (b[from] - a[from] || 1));
}

export function nearestPoint(points: Point[], y: number): Point | null {
  return points.reduce<Point | null>((best, point) => (!best || Math.abs(point.y - y) < Math.abs(best.y - y) ? point : best), null);
}

export function pointFor(points: Point[], row: number, at: number | null): Point | null {
  return points.reduce<Point | null>((best, point) => {
    if (point.row !== row) return best;
    if (at === null) return best ?? point;
    return !best || Math.abs(point.at - at) < Math.abs(best.at - at) ? point : best;
  }, null);
}

export const mostOffset = ({ height, view }: Geometry) => Math.max(0, height - view);

export function restAt({ boxes, rests }: Geometry, y: number): number {
  if (boxes.length === 0) return 0;
  let index = 0;
  while (index < boxes.length - 1 && boxes[index + 1].from <= y) index += 1;
  const box = boxes[index];
  const next = boxes[index + 1];
  if (!next || y <= box.to) return rests[index];
  return rests[index] + (rests[index + 1] - rests[index]) * between((y - box.to) / (next.from - box.to || 1), 0, 1);
}

export function carried(before: Laid, after: Laid, y: number): number | null {
  const row = before.geometry.boxes.reduce((last, box, index) => (box.y <= y ? index : last), 0);
  const was = before.geometry.boxes[row];
  const place = after.ids.indexOf(before.ids[row]);
  const box = after.geometry.boxes[place];
  if (!was || !box) return null;
  const into = y - was.y;
  if (into <= was.height) return box.y + (into * box.height) / was.height;
  return Math.min(box.y + box.height + into - was.height, after.geometry.boxes[place + 1]?.y ?? Infinity);
}

export function playLength(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
