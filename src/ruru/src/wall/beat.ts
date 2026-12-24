const STEADY_S = 0.02;
const NOMINAL = 0.01;
const ENOUGH = 10;
const SLOWEST = 5;
const SLIP = 0.75;
const LOST_FRAME = 1.5;
export const MAX_STRETCH_S = 0.04;
export const SAME_FRAME_S = 0.005;

export function beat(intervals: number[]): number | undefined {
  if (intervals.length < ENOUGH) return;
  const mean = intervals.reduce((sum, interval) => sum + interval, 0) / intervals.length;
  if (intervals.some((interval) => Math.abs(interval - mean) > Math.min(STEADY_S, mean / 2))) return;
  const rate = Math.round(1 / mean);
  if (rate < SLOWEST || Math.abs(rate * mean - 1) > NOMINAL) return;
  return 1 / rate;
}

interface Placed {
  raw: number;
  at: number;
  step: number;
  slot?: number;
}

export class BeatKeeper {
  private last: Placed | undefined;

  place(raw: number, every?: number, offset?: number): number {
    const placed = follow(raw, every, offset, this.last);
    this.last = placed;
    return placed.at;
  }
}

function follow(raw: number, every: number | undefined, offset: number | undefined, last: Placed | undefined): Placed {
  if (!last || raw < last.raw) return { raw, at: raw, step: 0 };
  const step = raw - last.raw;
  if (step < SAME_FRAME_S) return { ...last, raw, at: last.at + step };
  const onBeat = every !== undefined && offset !== undefined;
  const slot = onBeat ? nextSlot(raw, every, offset, last.slot) : undefined;
  const stretch = step > last.step * LOST_FRAME ? 0 : Math.min(step / 2, MAX_STRETCH_S);
  const most = Math.max(step + stretch, onBeat ? every : 0);
  return { raw, at: Math.min(Math.max(slot ?? raw, last.at + step / 2), last.at + most), step, slot };
}

function nextSlot(raw: number, every: number, offset: number, last: number | undefined): number {
  const nearest = (time: number) => Math.round((time + offset) / every) * every - offset;
  const next = last === undefined ? raw : nearest(last + every);
  return Math.abs(raw - next) > SLIP * every ? nearest(raw) : nearest(next);
}
