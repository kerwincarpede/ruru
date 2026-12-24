export interface Fold {
  from: number;
  to: number;
  wait: number;
}

export interface TimeMap {
  total: number;
  first: number;
  last: number;
  folds: Fold[];
  toPlay: (time: number) => number;
  toTime: (play: number) => number;
}

interface Pace {
  easy: number;
  total: number;
  before: number;
  after: number;
}

const SLOWS = 0.45;
const LONG = 240;
const MOST = 1.7;

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function along(xs: number[], ys: number[], x: number): number {
  if (x <= xs[0]) return ys[0];
  let low = 0;
  let high = xs.length - 1;
  if (x > xs[high]) return ys[high];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (xs[middle] < x) low = middle;
    else high = middle;
  }
  return ys[low] + ((ys[high] - ys[low]) * (x - xs[low])) / (xs[high] - xs[low] || 1);
}

export function mapOf(times: number[], plays: number[], total: number, long: number): TimeMap {
  return {
    total,
    first: times[0],
    last: times[times.length - 1],
    folds: times
      .slice(1)
      .map((time, index) => ({ from: plays[index], to: plays[index + 1], wait: time - times[index] }))
      .filter(({ wait }) => wait > long),
    toPlay: (time) => along(times, plays, time),
    toTime: (play) => along(plays, times, play),
  };
}

export function mapTimes(known: number[], { easy, total, before, after }: Pace): TimeMap {
  const times = [...new Set(known)].sort((a, b) => a - b);
  const weights = times.map((time, index) => {
    const wait = index === 0 ? 0 : time - times[index - 1];
    return wait <= easy ? wait : easy * Math.min(MOST, 1 + SLOWS * Math.log2(wait / easy));
  });
  const sum = weights.reduce((all, weight) => all + weight, 0);
  const scale = sum > 0 ? (total - before - after) / sum : 0;
  let play = before;
  const plays = weights.map((weight) => (play += weight * scale));
  return mapOf(times, plays, sum > 0 ? total : before + after + 1, Math.max(easy * 2.5, LONG));
}

export function carried(before: TimeMap, after: TimeMap, play: number, live: boolean): number {
  if (live && play >= before.toPlay(before.last)) return Math.min(after.total, after.toPlay(after.last) + play - before.toPlay(before.last));
  const start = before.toPlay(before.first);
  if (play <= start) return Math.min(play, after.toPlay(after.first));
  const time = before.toTime(play);
  const inside = play - before.toPlay(time);
  return Math.min(after.total, after.toPlay(time) + inside);
}

export function waited(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h`;
  const days = Math.round(seconds / 86_400);
  return days === 1 ? "1 day" : `${days} days`;
}
