import { exactClock } from "../../app/times";
import type { IncidentStory, Shot, Track } from "./model";
import { midX, WIDE, type Box, type Room } from "./room";
import { along, clamp } from "./time";

export interface Hung {
  shot: Shot;
  box: Box;
  mark: number;
  below: boolean;
  shown: boolean;
  reach: Reach;
}

export interface Reach {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Lane {
  track: Track;
  band: Box;
  label: Box;
  look: "above" | "beside" | "flat";
  told: boolean;
  camera: { x: number; y: number; r: number };
  wire: number;
  from: number;
  to: number;
  x: (play: number) => number;
  shots: Hung[];
}

export interface Clock {
  x: number;
  y: number;
  text: string;
  note: boolean;
}

export interface Columns {
  x: number;
  r: number;
  start: number;
  names: number;
  end: number;
  top: number;
  bottom: number;
  desk?: boolean;
  tall?: boolean;
  middle?: number;
  slot?: number;
  most?: number;
  clocks?: number;
  crease?: number;
}

export interface Laned {
  lanes: Lane[];
  clocks: Clock[];
  bottom: number;
}

interface Need {
  from: number;
  to: number;
  space: number;
}

export const GAP = 6;
export const LABEL = 25;
export const FOOT = 11;
const SHORT = 21;
const CLOCK = 52;
const FLAT = 40;
const UNDER = 7;
const INSET = 6;
const SMALLEST = 24;
const CLEAR = 7;
const LONE = 420;
const GROWN = 1.06;
const EVEN = 0.5;
const APART = 14;
const TOUCH = 44;

function packed(plays: number[], needs: Need[], width: number): number[] | null {
  const least = plays.map(() => 0);
  const before = needs.slice().sort((a, b) => a.to - b.to);
  let next = 0;
  for (let index = 0; index < plays.length; index += 1) {
    if (index > 0) least[index] = least[index - 1];
    for (; before[next]?.to === index; next += 1) least[index] = Math.max(least[index], least[before[next].from] + before[next].space);
  }
  const last = plays.length - 1;
  const spare = width - least[last];
  if (spare < -0.01) return null;
  const span = plays[last] - plays[0];
  return least.map((at, index) => at + (span > 0 ? (spare * (plays[index] - plays[0])) / span : 0));
}

export function axisOf(plays: number[], needs: Need[], width: number): number[] | null {
  const last = plays.length - 1;
  const early = packed(plays, needs, width);
  const late = packed(
    plays.map((play) => -play).reverse(),
    needs.map(({ from, to, space }) => ({ from: last - to, to: last - from, space })),
    width,
  );
  return early && late && early.map((at, index) => (at + width - late[last - index]) / 2);
}

function folded(plays: number[], needs: Need[], width: number, crease: number, pictured: Need[]): number[] | null {
  const last = plays.length - 1;
  const span = plays[last] - plays[0] || 1;
  const away = (split: number) => Math.abs(((plays[split] + plays[split + 1]) / 2 - plays[0]) / span - crease / width);
  const splits = plays.slice(1).map((_, split) => split).sort((a, b) => away(a) - away(b));
  for (const split of splits) {
    const before = axisOf(
      [...plays.slice(0, split + 1), plays[split]],
      [...needs.filter(({ to }) => to <= split), ...pictured.filter(({ from }) => from <= split).map((need) => ({ ...need, to: split + 1 }))],
      crease,
    );
    const inside = ({ from, to, space }: Need) => ({ from: from - split, to: to - split, space });
    const after =
      before &&
      axisOf(
        [plays[split + 1], ...plays.slice(split + 1)],
        [...needs.filter(({ from }) => from > split).map(inside), ...pictured.filter(({ from }) => from > split).map(({ from, space }) => ({ from: 0, to: from - split, space }))],
        width - crease,
      );
    if (before && after) return [...before.slice(0, -1), ...after.slice(1).map((at) => at + crease)];
  }
  return null;
}

const evenly = (all: number[], count: number) => (all.length <= count ? all : count === 1 ? [all[0]] : [...new Set(Array.from({ length: count }, (_, index) => all[Math.round((index * (all.length - 1)) / (count - 1))]))]);

interface Sizes {
  left: number;
  right: number;
  largest: number;
  easy: number;
  step: 1 | 2;
  crease?: number;
}

interface Hanging {
  wide: number;
  shown: Set<Shot>;
  x: (play: number) => number;
}

export function hang(tracks: Track[], { left, right, largest, easy, step, crease }: Sizes): Hanging {
  const plays = [...new Set(tracks.flatMap(({ seen, shots }) => [...seen.flatMap(({ from, to }) => [from, to]), ...shots.map(({ play }) => play)]))].sort((a, b) => a - b);
  if (plays.length === 0) plays.push(0);
  const knots = [plays[0], ...plays, plays[plays.length - 1]];
  const end = knots.length - 1;
  const knotOf = new Map(plays.map((play, index) => [play, index + 1]));
  const second = (EVEN * (right - left - INSET * 2)) / (plays[plays.length - 1] - plays[0] || 1);
  const spread = plays.slice(1).map((play, index): Need => ({ from: index + 1, to: index + 2, space: Math.min(APART, (play - plays[index]) * second) }));
  const lanes = tracks.map(({ shots }) => [...new Map(shots.map((shot) => [knotOf.get(shot.play) as number, shot]).reverse() as [number, Shot][])].sort(([a], [b]) => a - b));
  const solve = (picked: number[][], wide: number) => {
    const needs: Need[] = [
      { from: 0, to: 1, space: INSET },
      { from: end - 1, to: end, space: INSET },
      ...spread,
    ];
    for (const lane of picked) {
      if (lane.length === 0) continue;
      needs.push({ from: 0, to: lane[0], space: wide / 2 }, { from: lane[lane.length - 1], to: end, space: wide / 2 });
      if (step === 2 && lane.length > 1) needs.push({ from: 0, to: lane[1], space: wide / 2 }, { from: lane[lane.length - 2], to: end, space: wide / 2 });
      for (let index = step; index < lane.length; index += 1) needs.push({ from: lane[index - step], to: lane[index], space: wide + GAP });
      if (step === 2) for (let index = 1; index < lane.length; index += 1) needs.push({ from: lane[index - 1], to: lane[index], space: INSET * 2 });
    }
    if (crease === undefined) return axisOf(knots, needs, right - left);
    const pictured = [...new Set(picked.flat())].map((knot) => ({ from: knot, to: knot, space: wide / 2 + CLEAR }));
    return folded(knots, needs, right - left, crease - left, pictured);
  };
  const largestFor = (picked: number[][], low: number) => {
    if (solve(picked, largest)) return largest;
    let high = largest;
    let fits = low;
    for (let round = 0; round < 9; round += 1) {
      const middle = (fits + high) / 2;
      if (solve(picked, middle)) fits = middle;
      else high = middle;
    }
    return fits;
  };

  const all = lanes.map((lane) => lane.map(([knot]) => knot));
  const comfortable = Math.min(largest, easy);
  let count = Math.max(1, ...all.map(({ length }) => length));
  while (count > 1 && !solve(all.map((lane) => evenly(lane, count)), comfortable)) count -= 1;
  const picked = all.map((lane) => evenly(lane, count));
  const wide = largestFor(picked, solve(picked, comfortable) ? comfortable : SMALLEST);
  if (step === 1) {
    all.forEach((lane, index) => {
      for (const knot of lane) {
        if (picked[index].includes(knot)) continue;
        const more = [...picked[index], knot].sort((a, b) => a - b);
        if (solve(picked.with(index, more), wide)) picked[index] = more;
      }
    });
  }
  const places = (solve(picked, wide) ?? knots.map((_, index) => ((right - left) * index) / end)).slice(1, -1).map((place) => left + place);
  return {
    wide,
    shown: new Set(lanes.flatMap((lane, index) => lane.filter(([knot]) => picked[index].includes(knot)).map(([, shot]) => shot))),
    x: (play) => along(plays, places, play),
  };
}

const share = (missing: number, before: number, after: number): [number, number] => {
  const first = Math.min(Math.max(0, before), missing / 2);
  const second = Math.min(Math.max(0, after), missing - first);
  return [Math.min(Math.max(0, before), missing - second), second];
};

export function reachOf(box: Box, others: Box[], room: Box): Reach {
  const nearest = (gaps: number[], most: number) => Math.min(most, ...gaps.filter((gap) => gap >= 0).map((gap) => gap / 2));
  const [left, right] = share(
    Math.max(0, TOUCH - box.w),
    nearest(others.map((other) => box.x - other.x - other.w), box.x - room.x),
    nearest(others.map((other) => other.x - box.x - box.w), room.x + room.w - box.x - box.w),
  );
  const inline = others.filter((other) => other.x < box.x + box.w && other.x + other.w > box.x);
  const [top, bottom] = share(
    Math.max(0, TOUCH - box.h),
    nearest(inline.map((other) => box.y - other.y - other.h), box.y - room.y),
    nearest(inline.map((other) => other.y - box.y - box.h), room.y + room.h - box.y - box.h),
  );
  return { top, right, bottom, left };
}

function clocksOf(lanes: Lane[], { map }: IncidentStory, { scale, measure }: Room, desk: boolean, y: number, right: number): Clock[] {
  const width = CLOCK * scale;
  const apart = (desk ? 84 : 72) * scale;
  const [first] = lanes;
  const shots = lanes.flatMap((lane) => lane.shots);
  const shown = shots.filter((one) => one.shown);
  const above = first.shots.filter((one) => one.shown && !one.below);
  const clocks: Clock[] = [];
  let left = 0;
  if (shown.length < shots.length) {
    const text = `${shown.length} of ${shots.length} pictures shown`;
    clocks.push({ x: first.band.x, y, text, note: true });
    left = first.band.x + measure(text, 13, 450) + 8;
  }
  const times = [above, shown].map((some) => some.map(({ shot }) => shot.play));
  times.push(lanes.flatMap(({ track }) => track.seen.flatMap(({ from, to }) => [from, to])));
  for (const play of new Set(times.flatMap((some) => some.sort((a, b) => a - b)))) {
    const x = first.x(play);
    const wrong = above.some(({ shot, box }) => shot.play !== play && Math.abs(midX(box) - x) < box.w / 2 + 3);
    if (wrong || x - width / 2 < left || x + width / 2 > right || clocks.some((clock) => !clock.note && Math.abs(clock.x - x) < apart)) continue;
    clocks.push({ x, y, text: exactClock(map.toTime(play)), note: false });
  }
  return clocks;
}

export function layLanes(story: IncidentStory, room: Room, given: Columns): Laned {
  const { tracks } = story;
  if (tracks.length === 0) return { lanes: [], clocks: [], bottom: given.bottom };
  let { top, bottom } = given;
  const { desk = false, slot: fixed } = given;
  const count = tracks.length;
  const most = Math.max(1, ...tracks.map(({ shots }) => shots.length));
  const idleHeight = desk ? 84 : 66;
  const showing = tracks.filter(({ shots }) => shots.length > 0).length;
  const idleRoom = (count - 1) * idleHeight;
  const lone = !fixed && showing === 1 && bottom - top - idleRoom >= (count === 1 ? 0 : 250);
  if (lone) {
    const half = Math.ceil(most / 2) + 0.4;
    const picture = Math.min(desk ? 460 : LONE, (given.end - given.start) / half - GAP) / WIDE;
    const height = Math.min(bottom - top, (most > 2 ? picture * 2 + 46 : picture + 60) + 86 + idleRoom);
    if (given.middle !== undefined) top = clamp(given.middle - height / 2 - 12, top, bottom - height);
    bottom = top + height;
  }
  const height = bottom - top;
  const idle = fixed ? [] : tracks.filter(({ shots }) => shots.length === 0);
  const some = idle.length > 0 && idle.length < count;
  const low = Math.min(height / count, idleHeight);
  const slot = fixed ?? (some ? (height - idle.length * low) / (count - idle.length) : height / count);
  const tall = given.tall || slot >= (desk ? 104 : 86);
  const flat = !tall && (fixed !== undefined || slot < FLAT);
  const label = tall ? (fixed ? SHORT : LABEL) * room.scale : 0;
  const left = tall ? given.start : given.start + given.names;
  const right = given.end;
  const widest = given.most ?? (desk ? clamp(room.width * 0.16, 170, 380) : lone ? LONE : count <= 2 ? 220 : 160);
  const reach = Math.min(given.r, slot / 2 - 3);
  const easy = desk ? (count > 3 ? 50 : 78) : 36;
  const lasting = tracks.some(({ seen, shots }) => shots.length === 1 && seen.some(({ from, to }) => to > from));
  const single = flat ? slot - UNDER * 2 - 4 : fixed ? slot - label - reach - 12 : slot - label - FOOT - (tall ? 22 : 4);
  const double = tall ? (slot - label - (fixed ? 38 : FOOT + 46)) / 2 : 0;
  const sizes = { left, right, crease: given.crease, largest: clamp((single / GROWN) * WIDE, SMALLEST, (lone || count === 1) && most === 1 && lasting ? Math.min(widest, (right - left) * 0.66) : widest), easy };
  const one = hang(tracks, { ...sizes, step: 1 });
  const two = double * WIDE >= Math.min(easy, 96) * 0.9 ? hang(tracks, { ...sizes, largest: Math.min(double * WIDE, widest), step: 2 }) : null;
  const twoSided = two !== null && (two.shown.size > one.shown.size || (two.shown.size === one.shown.size && two.wide > one.wide));
  const { wide, shown, x } = two && twoSided ? two : one;
  const high = wide / WIDE;
  const free = Math.max(0, slot - label - high - (fixed ? reach + 10 : FOOT));

  let y = top;
  const lanes = tracks.map((track): Lane => {
    const quiet = idle.includes(track) && some;
    const own = quiet ? low : slot;
    const start = y;
    y += own;
    const pad = tall ? Math.min(fixed ? 4 : 9, free * 0.4, quiet ? own * 0.12 : 99) : 0;
    const under = start + pad + label;
    const spare = tall ? free - pad : free;
    const centre = under + Math.min(spare, Math.max(spare * (tall ? 0.42 : 0.5), high * (GROWN - 1) + 3)) + high / 2;
    let wire = centre + high / 2 + 7;
    if (quiet) wire = start + (tall ? Math.max(own * 0.66, label + pad + 6) : own * 0.6);
    else if (flat) wire = start + own - UNDER;
    else if (twoSided) wire = start + label + (slot - label) / 2 + 2;
    const order = track.shots.filter((shot) => shown.has(shot));
    const band = { x: given.x - given.r - 9, y: start + 1.5, w: right - given.x + given.r + 17, h: own - 3 };
    const hung = track.shots.map((shot): Omit<Hung, "reach"> => {
      const at = order.indexOf(shot);
      const mark = x(shot.play);
      if (at < 0) return { shot, box: { x: mark - 5, y: wire - 5, w: 10, h: 10 }, mark, below: false, shown: false };
      const below = twoSided && at % 2 === 1;
      const middle = flat ? start + 3 + high / 2 : twoSided ? wire + (below ? 1 : -1) * ((fixed ? 11 : 16) + high / 2) : centre;
      return { shot, box: { x: mark - wide / 2, y: middle - high / 2, w: wide, h: high }, mark, below, shown: true };
    });
    const pressed = { ...band, x: given.x + TOUCH / 2, w: band.x + band.w - given.x - TOUCH / 2 };
    return {
      track,
      band,
      label: tall ? { x: left, y: start + pad, w: right - left, h: label } : { x: given.start, y: start + 2, w: given.names - 8, h: flat ? own - 4 : Math.max(16, wire - 8 - start) },
      look: tall ? "above" : flat ? "flat" : "beside",
      told: tall || (!flat && slot >= 54 * room.scale),
      camera: { x: given.x, y: flat ? start + own / 2 : wire, r: reach },
      wire,
      from: flat ? left - 2 : given.x + reach,
      to: right - 6,
      x,
      shots: hung.map((one) => ({ ...one, reach: reachOf(one.box, hung.filter((other) => other !== one).map(({ box }) => box), pressed) })),
    };
  });
  return { lanes, clocks: clocksOf(lanes, story, room, desk, given.clocks ?? top - 6, right + 14), bottom: y };
}
