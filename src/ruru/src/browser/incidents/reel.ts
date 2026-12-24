import type { IncidentDetail } from "../../app/api";
import { clipAddress, clipLength, clipsOf, playOf } from "../incidentData";

export const CLIP_BEFORE = 5;

const LAST = 0.01;
const WIDE = 16 / 9;
const TILE_END = 0.1;
const FAR = 1.5;
const BEHIND = 0.35;
const AHEAD = 0.15;

interface Part {
  clip: number;
  from: number;
  to: number;
}

export interface Piece extends Part {
  camera: string;
  starts: number;
  address: string;
}

interface Run {
  from: number;
  to: number;
  at: number;
}

export interface Reel {
  pieces: Piece[];
  spans: Part[];
  runs: Run[];
  length: number;
}

export function reelOf(detail: IncidentDetail): Reel {
  const cameras: string[] = [];
  const covered = new Map<string, number>();
  const pieces: Piece[] = [];
  const spans: Part[] = [];
  const runs: Run[] = [];
  let length = 0;
  for (const clip of clipsOf(detail)) {
    const event = detail.events[clip];
    const { camera } = event;
    const over = playOf(event, detail.ended);
    const starts = event.at - CLIP_BEFORE;
    const to = starts + clipLength(event, Math.max(over, event.at));
    spans.push({ clip, from: starts, to });
    if (!covered.has(camera)) cameras.push(camera);
    const from = Math.max(starts, covered.get(camera) ?? starts);
    if (to <= from) continue;
    covered.set(camera, to);
    pieces.push({ clip, camera, starts, from, to, address: clipAddress(detail.id, event, over) });
    const run = runs.at(-1);
    const more = to - Math.max(from, run?.to ?? from);
    if (run && from <= run.to) run.to = Math.max(run.to, to);
    else runs.push({ from, to, at: length });
    length += Math.max(0, more);
  }
  pieces.sort((a, b) => cameras.indexOf(a.camera) - cameras.indexOf(b.camera) || a.from - b.from);
  return { pieces, spans, runs, length };
}

const runAt = ({ runs }: Reel, time: number) => runs.findLast(({ at }) => at <= time) ?? runs[0];

export function realAt(reel: Reel, time: number): number {
  const run = runAt(reel, time);
  return run.from + time - run.at;
}

export function timeAt({ runs }: Reel, real: number): number {
  const run = runs.find(({ to }) => real < to) ?? runs[runs.length - 1];
  return run.at + Math.min(run.to - run.from, Math.max(0, real - run.from));
}

export function partsAt<T extends Part>(reel: Reel, parts: T[], time: number): T[] {
  const real = Math.min(realAt(reel, time), runAt(reel, time).to - LAST);
  return parts.filter(({ from, to }) => from <= real && real < to);
}

export function nextGood(reel: Reel, time: number, bad: (clip: number) => boolean): number {
  const real = realAt(reel, time);
  const times = reel.pieces.filter(({ clip, to }) => to > real && !bad(clip)).map(({ from }) => timeAt(reel, Math.max(from, real)));
  return Math.min(reel.length, ...times);
}

export type Pace = "go" | "rest" | "catch" | "seek" | "wait";

export interface Seen {
  want: number;
  now: number;
  length: number;
  ready: boolean;
  seeking: boolean;
  speed: number;
}

export function paceOf({ want, now, length, ready, seeking, speed }: Seen): Pace {
  if (!(length > 0)) return "wait";
  if (want >= length - TILE_END) return "rest";
  if (seeking) return "wait";
  if (Math.abs(want - now) > FAR * speed) return "seek";
  if (now >= length - TILE_END && now >= want) return "rest";
  if (!ready) return "wait";
  if (want - now > BEHIND * speed) return "catch";
  return now - want > AHEAD * speed ? "rest" : "go";
}

export function columnsFor(tiles: number, { width, height }: { width: number; height: number }): number {
  let best = 1;
  let most = 0;
  for (let columns = 1; columns <= tiles; columns += 1) {
    const size = Math.min(width / columns, (height / Math.ceil(tiles / columns)) * WIDE);
    if (size >= most) [best, most] = [columns, size];
  }
  return best;
}
