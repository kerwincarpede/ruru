export const WIDE = 16 / 9;

const GAP = 4;
const LEAST = 0.3;
const LITTLE = 0.01;
const SHARES = Array.from({ length: 56 }, (_, step) => 0.15 + step / 100);

export interface Room {
  width: number;
  height: number;
}

export interface Place extends Room {
  left: number;
  top: number;
}

interface Packed extends Room {
  size: number;
  rows: number[][];
}

const sum = (numbers: number[]) => numbers.reduce((all, one) => all + one, 0);
const gaps = (count: number) => GAP * (count - 1);
const middle = (room: number, taken: number) => (room - taken) / 2;

function rowsWithin(ratios: number[], limit: number): number[][] {
  const rows: number[][] = [];
  for (const ratio of ratios) {
    const row = rows.at(-1);
    if (row && sum(row) + ratio <= limit + LITTLE) row.push(ratio);
    else rows.push([ratio]);
  }
  return rows;
}

function pack(ratios: number[], { width, height }: Room, most: number, across: boolean): Packed {
  const limits = ratios.flatMap((_, from) => ratios.slice(from).map((_, more) => sum(ratios.slice(from, from + more + 1))));
  limits.sort((a, b) => (across ? b - a : a - b));
  let best: Packed = { size: 0, rows: [], width: 0, height: 0 };
  for (const limit of limits) {
    const rows = rowsWithin(ratios, limit);
    const size = Math.min(most, (height - gaps(rows.length)) / rows.length, ...rows.map((row) => (width - gaps(row.length)) / sum(row)));
    if (size <= best.size + LITTLE) continue;
    best = { size, rows, width: Math.max(...rows.map((row) => sum(row) * size + gaps(row.length))), height: rows.length * size + gaps(rows.length) };
  }
  return best;
}

function spread({ size, rows, width }: Packed, left: number, top: number): Place[] {
  return rows.flatMap((row, line) => {
    let at = left + middle(width, sum(row) * size + gaps(row.length));
    return row.map((ratio) => {
      const place = { left: at, top: top + line * (size + GAP), width: ratio * size, height: size };
      at += place.width + GAP;
      return place;
    });
  });
}

function around(ratio: number, others: number[], room: Room): Place[] {
  let best = { score: 0, places: [] as Place[] };
  for (const beside of [true, false]) {
    for (const share of SHARES) {
      const strip = beside ? { ...room, width: room.width * share } : { ...room, height: room.height * share };
      const left = beside ? { ...room, width: room.width - strip.width - GAP } : { ...room, height: room.height - strip.height - GAP };
      const size = Math.min(left.height, left.width / ratio);
      const small = pack(others, strip, (size - GAP) / 2, !beside);
      const score = Math.min(size, small.size / LEAST) + small.size * LITTLE;
      if (score <= best.score) continue;
      const large = { width: size * ratio, height: size };
      const whole = beside ? { width: large.width + GAP + small.width, height: Math.max(large.height, small.height) } : { width: Math.max(large.width, small.width), height: large.height + GAP + small.height };
      const x = middle(room.width, whole.width);
      const y = middle(room.height, whole.height);
      const first = beside ? { left: x, top: y + middle(whole.height, large.height) } : { left: x + middle(whole.width, large.width), top: y };
      const rest = beside ? spread(small, x + large.width + GAP, y + middle(whole.height, small.height)) : spread(small, x + middle(whole.width, small.width), y + large.height + GAP);
      best = { score, places: [{ ...large, ...first }, ...rest] };
    }
  }
  return best.places;
}

function onPixels({ left, top, width, height }: Place): Place {
  const [x, y] = [Math.round(left), Math.round(top)];
  return { left: x, top: y, width: Math.round(left + width) - x, height: Math.round(top + height) - y };
}

export function arrange(ratios: number[], room: Room, large = -1): Place[] {
  if (ratios.length === 0 || room.width <= 0 || room.height <= 0) return [];
  if (ratios.length === 1) return [{ left: 0, top: 0, ...room }];
  if (large < 0) {
    const all = pack(ratios, room, Infinity, true);
    return spread(all, middle(room.width, all.width), middle(room.height, all.height)).map(onPixels);
  }
  const [first, ...rest] = around(ratios[large], ratios.toSpliced(large, 1), room).map(onPixels);
  return rest.toSpliced(large, 0, first);
}
