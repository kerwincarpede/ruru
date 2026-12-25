import type { Footage } from "../../app/api";
import { timeAt, type Piece, type Reel } from "./reel";

const PADDING = 3;
const SHORTEST = 2;
const NEAR = 0.05;

export interface Stretch {
  from: number;
  to: number;
}

function joined(stretches: Stretch[]): Stretch[] {
  const all: Stretch[] = [];
  for (const { from, to } of [...stretches].sort((a, b) => a.from - b.from)) {
    const last = all.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else all.push({ from, to });
  }
  return all;
}

function around(reel: Reel, { from, to }: Piece, starts: number, ends: number): Stretch[] {
  const first = Math.max(from, starts - PADDING);
  const last = Math.min(to, ends + PADDING);
  if (first >= last) return [];
  const begins = timeAt(reel, first);
  return [{ from: begins, to: begins + last - first }];
}

export function quietOf(reel: Reel, footage: Footage, alarms: number[] = []): Stretch[] {
  const { pieces, triggers } = footage;
  if (!pieces.some(({ tracked }) => tracked && tracked.length > 0)) return [];
  const moments = [...triggers, ...alarms];
  const kept = reel.pieces.flatMap((piece) => {
    const tracked = pieces[piece.clip].tracked?.map(([from, to]) => [from / 1000, to / 1000]) ?? [[piece.from, piece.to]];
    return [...tracked, ...moments.map((at) => [at, at])].flatMap(([from, to]) => around(reel, piece, from, to));
  });
  const busy = joined(kept);
  return [0, ...busy.map(({ to }) => to)].map((from, index) => ({ from, to: busy[index]?.from ?? reel.length })).filter(({ from, to }) => to - from >= SHORTEST);
}

export function quietAt(quiet: Stretch[], time: number): Stretch | null {
  return quiet.find(({ from, to }) => from <= time && time < to - NEAR) ?? null;
}

export function jumpFrom(quiet: Stretch[], time: number, chosen: number | null): number | null {
  const stretch = quietAt(quiet, time);
  if (!stretch || (chosen !== null && quietAt(quiet, chosen) === stretch)) return null;
  return stretch.to;
}

export function stepOver(quiet: Stretch[], now: number, by: number): number {
  const to = now + by;
  const stretch = quietAt(quiet, to);
  if (!stretch || stretch === quietAt(quiet, now)) return to;
  return by > 0 ? stretch.to : to - (stretch.to - stretch.from);
}
