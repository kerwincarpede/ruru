import { along, between, mostOffset, nearestPoint, restAt, type Geometry, type Point } from "./timeline";

const GO = 13;
const SETTLE = 11;
const CATCH = 30;
const STILL = 0.3;
const STEEPEST = 12;
const EDGE = 40;
const EDGE_SPEED = 1500;
const LONGEST_FRAME = 0.05;
const BAR = 80;

interface Spring {
  value: number;
  speed: number;
}

export function spring(at: Spring, target: number, stiffness: number, seconds: number): Spring {
  const away = at.value - target;
  const pull = at.speed + stiffness * away;
  const fade = Math.exp(-stiffness * seconds);
  const value = (away + pull * seconds) * fade;
  const speed = (at.speed - stiffness * pull * seconds) * fade;
  return Math.abs(value) < STILL && Math.abs(speed) < STILL * 20 ? { value: target, speed: 0 } : { value: target + value, speed };
}

export function stretched(moved: number, room: number, range: number): number {
  if (range <= 0 || room <= 0) return 0;
  const bend = between((range - room) / (room * room), 0, (STEEPEST - 1) / (2 * room));
  const by = Math.min(moved, room);
  return Math.min(range, by + bend * by * by);
}

interface Hold {
  pointer: number;
  from: number;
  y: number;
  extra: number;
}

export interface Frame {
  y: number;
  offset: number;
  head: number;
  scroll: number;
  at: number;
  still: boolean;
}

const EMPTY: Geometry = { points: [], boxes: [], gaps: [], rests: [], height: 0, view: 0 };

export function createDrive() {
  let geometry = EMPTY;
  let place: Spring = { value: 0, speed: 0 };
  let aside: Spring = { value: 0, speed: 0 };
  let lag: Spring = { value: 0, speed: 0 };
  let goal: number | null = null;
  let hold: Hold | null = null;

  const ends = () => {
    const { points } = geometry;
    return { first: points[0]?.y ?? 0, last: points[points.length - 1]?.y ?? 0 };
  };
  const offset = () => between(restAt(geometry, place.value) + aside.value, 0, mostOffset(geometry));
  const keepOffset = (wanted: number) => {
    aside = { value: between(wanted, 0, mostOffset(geometry)) - restAt(geometry, place.value), speed: 0 };
  };

  const follow = () => {
    if (!hold) return;
    const { first, last } = ends();
    const { pointer, from, y } = hold;
    const down = pointer >= from;
    const room = down ? last - mostOffset(geometry) - from : from - first;
    const range = down ? last - y : y - first;
    const free = between(range, 0, Math.abs(pointer - from));
    const by = mostOffset(geometry) > 0 ? stretched(Math.abs(pointer - from), room, range) : free;
    place = { value: between(y + (down ? by : -by) + hold.extra, first, last), speed: 0 };
    keepOffset(place.value - pointer);
  };

  return {
    lay: (next: Geometry, point: Point | null, going: number | null = null) => {
      const before = geometry.points.length > 0 ? place.value - offset() : null;
      const resized = Math.abs(geometry.view - next.view) > BAR;
      geometry = next;
      if (hold) return follow();
      if (point && going !== null && before !== null && !resized) {
        place = { value: going, speed: place.speed };
        goal = point.y;
        return keepOffset(going - before);
      }
      if (point) place = { value: point.y, speed: 0 };
      goal = null;
      aside = { value: 0, speed: 0 };
      lag = { value: 0, speed: 0 };
      if (before !== null && !resized) keepOffset(place.value - before);
    },
    go: (y: number, soft: boolean) => {
      hold = null;
      if (soft) {
        goal = y;
        return;
      }
      place = { value: y, speed: 0 };
      aside = { value: 0, speed: 0 };
      lag = { value: 0, speed: 0 };
      goal = null;
    },
    scrollTo: (s: number) => {
      place = { value: along(geometry.points, s, "s", "y"), speed: 0 };
      goal = null;
    },
    stop: () => {
      goal = null;
      place = { ...place, speed: 0 };
    },
    grab: (pointer: number, there: boolean) => {
      const held = offset();
      const screen = place.value - held + lag.value;
      const { first, last } = ends();
      const y = there ? between(held + pointer, first, last) : place.value;
      goal = null;
      hold = { pointer, from: pointer, y, extra: 0 };
      place = { value: y, speed: 0 };
      keepOffset(held);
      if (there) lag = { value: screen - (y - offset()), speed: 0 };
      else hold.from = between(screen, 0, geometry.view);
    },
    drag: (pointer: number) => {
      if (!hold) return;
      hold.pointer = between(pointer, 0, geometry.view);
      follow();
    },
    release: (): Point | null => {
      hold = null;
      const point = nearestPoint(geometry.points, place.value);
      if (point) goal = point.y;
      return point;
    },
    holding: () => hold !== null,
    going: () => goal !== null,
    where: () => place.value,
    nearest: () => nearestPoint(geometry.points, place.value),
    tick: (elapsed: number): Frame => {
      const seconds = Math.min(elapsed, LONGEST_FRAME);
      let still = true;
      if (hold) {
        const { pointer } = hold;
        const near = pointer < EDGE ? pointer / EDGE - 1 : Math.max(0, (pointer - geometry.view + EDGE) / EDGE);
        const { first, last } = ends();
        const more = near < 0 ? place.value > first : place.value < last;
        if (near !== 0 && more && hold.pointer !== hold.from && mostOffset(geometry) > 0) {
          hold.extra += near * EDGE_SPEED * seconds;
          follow();
          still = false;
        }
      } else {
        if (goal !== null) {
          place = spring(place, goal, GO, seconds);
          if (place.value === goal && place.speed === 0) goal = null;
          still = false;
        }
        if (aside.value !== 0) {
          aside = spring(aside, 0, SETTLE, seconds);
          still = false;
        }
      }
      if (lag.value !== 0) {
        lag = spring(lag, 0, CATCH, seconds);
        still = false;
      }
      const y = place.value;
      const from = offset();
      return { y, offset: from, head: y - from + lag.value, scroll: along(geometry.points, y, "y", "s"), at: along(geometry.points, y, "y", "at"), still };
    },
  };
}

export type Drive = ReturnType<typeof createDrive>;
