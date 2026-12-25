import type { Footage, FootagePiece } from "../../app/api";
import { lengthOf } from "./footage";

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

function around({ from, to, at }: FootagePiece, starts: number, ends: number): Stretch[] {
  const first = Math.max(from, starts - PADDING * 1000);
  const last = Math.min(to, ends + PADDING * 1000);
  return first < last ? [{ from: (at + first - from) / 1000, to: (at + last - from) / 1000 }] : [];
}

export function quietOf(footage: Footage, alarms: number[] = []): Stretch[] {
  const { pieces, triggers } = footage;
  if (!pieces.some(({ tracked }) => tracked && tracked.length > 0)) return [];
  const moments = [...triggers, ...alarms].map((at) => at * 1000);
  const kept = pieces.flatMap((piece) => {
    const tracked = piece.tracked ?? [[piece.from, piece.to]];
    return [...tracked, ...moments.map((at) => [at, at])].flatMap(([from, to]) => around(piece, from, to));
  });
  const busy = joined(kept);
  return [0, ...busy.map(({ to }) => to)].map((from, index) => ({ from, to: busy[index]?.from ?? lengthOf(footage) })).filter(({ from, to }) => to - from >= SHORTEST);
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
