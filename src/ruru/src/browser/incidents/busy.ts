import type { Footage } from "../../app/api";
import type { Spot } from "./footage";
import type { Piece, Reel } from "./reel";
import { between } from "./timeline";

const AROUND = 3;
const PAUSE = 10;
const EDGE = 1;

interface Stretch {
  from: number;
  to: number;
}

const holds = ({ from, to }: Stretch, at: number) => from <= at && at < to;

function busyIn({ clip, from, to }: Piece, { pieces }: Footage): Stretch[] {
  const { tracked } = pieces[clip];
  if (!tracked) return [{ from, to }];
  const all: Stretch[] = [];
  for (const [starts, ends] of [...tracked].sort((a, b) => a[0] - b[0])) {
    const next = { from: Math.max(from, starts / 1000 - AROUND), to: Math.min(to, ends / 1000 + AROUND) };
    const last = all.at(-1);
    if (next.from >= next.to) continue;
    if (last && next.from - last.to <= PAUSE) last.to = Math.max(last.to, next.to);
    else all.push(next);
  }
  return all;
}

function heldIn({ from, to }: Piece, busy: Stretch[], at: number): Stretch | null {
  const moment = between(at, from, to);
  if (busy.some((one) => holds(one, moment))) return null;
  return {
    from: Math.max(from, ...busy.filter((one) => one.to <= moment).map((one) => one.to)),
    to: Math.min(to, ...busy.filter((one) => one.from > moment).map((one) => one.from)),
  };
}

export function busyReel(reel: Reel, footage: Footage, held: Spot | null = null): Reel {
  const recorded = reel.recorded.map((piece) => ({ piece, busy: busyIn(piece, footage) }));
  const holding = held && recorded.find(({ piece }) => piece.camera === held.camera && piece.from - EDGE <= held.at && held.at <= piece.to + EDGE);
  const extra = held && holding ? heldIn(holding.piece, holding.busy, held.at) : null;

  const distance = (camera: string, at: number): [rank: number, away: number] => {
    const mine = recorded.filter(({ piece }) => piece.camera === camera).flatMap(({ busy }) => busy);
    const before = mine.filter(({ to }) => to <= at).map(({ to }) => at - to);
    if (before.length > 0) return [0, Math.min(...before)];
    return mine.length > 0 ? [1, Math.min(...mine.map(({ from }) => from - at))] : [2, 0];
  };
  const nearest = (here: Piece[], at: number) => {
    const ranked = here.map((piece) => ({ piece, far: distance(piece.camera, at) }));
    return ranked.reduce((best, one) => (one.far[0] < best.far[0] || (one.far[0] === best.far[0] && one.far[1] < best.far[1]) ? one : best)).piece;
  };

  const pieces: Piece[] = [];
  const last = new Map<string, Piece>();
  for (const run of reel.runs) {
    const mine = recorded.filter(({ piece }) => holds(run, piece.from));
    if (mine.every(({ busy }) => busy.length === 0)) {
      pieces.push(...mine.map(({ piece }) => piece));
      continue;
    }
    const stretches = mine.flatMap(({ piece, busy }) => [piece, ...busy]);
    if (extra) stretches.push(extra);
    const edges = [...new Set(stretches.flatMap(({ from, to }) => [from, to]))].filter((at) => run.from <= at && at <= run.to).sort((a, b) => a - b);
    for (const [index, from] of edges.slice(0, -1).entries()) {
      const to = edges[index + 1];
      const here = mine.filter(({ piece }) => holds(piece, from));
      if (here.length === 0) continue;
      const busy = here.filter((one) => one.busy.some((stretch) => holds(stretch, from)) || (one === holding && extra !== null && holds(extra, from)));
      const shown = busy.length > 0 ? busy.map(({ piece }) => piece) : [nearest(here.map(({ piece }) => piece), from)];
      for (const piece of shown) {
        const before = last.get(piece.key);
        if (before && before.clip === piece.clip && before.to === from) {
          before.to = to;
          continue;
        }
        const next = { ...piece, from, to };
        last.set(piece.key, next);
        pieces.push(next);
      }
    }
  }
  return { ...reel, pieces };
}
