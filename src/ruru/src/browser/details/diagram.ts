import type { Cite, Diagram, DiagramPlace, DiagramStep, IncidentDetail, IncidentPicture } from "../../app/api";
import { shorten } from "../../ui/names";

export const DISC = 12;
const GRID = 20;
const APART = { flat: 2 * GRID, packed: GRID };
const DROP = 36;
const PAD = 12;
const AFTER = 9;
const EDGE = 8;
const BETWEEN = 10;
const LINE = 18;
const LETTER = 7.9;
const LOWEST = 52;
const WIDEST = 270;
const LANE = 9;
const ROW_GAP = 24;
const TIP = 7;
const TURN = 8;
const ASIDE = 5;
const NUDGE = 7;
const MOST_LINES = 4;
const MOST_GUTTERS = 8;
const NEAR = 3;

export interface Point {
  x: number;
  y: number;
}

export interface Box extends Point {
  width: number;
  height: number;
}

export interface PlannedPlace extends Box {
  name: string;
  kind: DiagramPlace["kind"];
  lines: string[];
  words: Box;
}

export interface PlannedStop extends Point {
  step: number;
  place: number;
  actor: number | null;
  seen: boolean;
}

export interface PlannedLeg {
  from: number;
  to: number;
  actor: number;
  seen: boolean;
  points: Point[];
  path: string;
  tip: string;
}

export interface Plan {
  width: number;
  height: number;
  places: PlannedPlace[];
  stops: PlannedStop[];
  legs: PlannedLeg[];
  wall: Box | null;
}

type Side = "top" | "bottom";

interface Cell {
  index: number;
  place: DiagramPlace;
  column: number;
  row: number;
  steps: number[];
  label: number;
  packed: boolean;
  x: number;
  width: number;
  words: number;
  first: number;
}

interface Leg {
  from: number;
  to: number;
  actor: number;
}

interface Route extends Leg {
  leave: Side;
  enter: Side;
  gaps: [number, number];
  a: number;
  b: number;
  across: number;
}

interface Run {
  route: number;
  gap: number;
  low: number;
  high: number;
  above: number[];
  below: number[];
  lane: number;
}

const wordsOf = (name: string) => name.trim().split(/\s+/);
const wide = (text: string) => text.length * LETTER;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function broken(name: string, most: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of wordsOf(name)) {
    if (line && line.length + 1 + word.length <= most) {
      line += ` ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (word.length > most) {
      lines.push(`${word.slice(0, most - 1)}-`);
      word = word.slice(most - 1);
    }
    line = word;
  }
  lines.push(line);
  return lines;
}

export function wrap(name: string, width: number, others: ReadonlySet<string> = new Set()): string[] {
  const most = Math.max(3, Math.floor(width / LETTER));
  let lines = broken(name, most);
  for (let length = name.length - 1; lines.length > MOST_LINES && length > 3; length -= 1) lines = broken(shorten(name, length, others) ?? name, most);
  return lines;
}

function settle(places: DiagramPlace[]): { column: number; row: number }[] {
  const taken = new Set<string>();
  const spots = places.map(({ column, row }) => {
    const free = (line: number) => [column, column - 1, column + 1, column - 2, column + 2].find((at) => at >= 1 && at <= 3 && !taken.has(`${at} ${line}`));
    let line = row;
    while (free(line) === undefined) line += 0.01;
    const at = free(line) ?? column;
    taken.add(`${at} ${line}`);
    return { column: at, row: line };
  });
  const rows = [...new Set(spots.map(({ row }) => row))].sort((a, b) => a - b);
  return spots.map(({ column, row }) => ({ column, row: rows.indexOf(row) }));
}

function orderIn(diagram: Diagram, place: number): number[] {
  const { steps, actors } = diagram;
  const groups: number[][] = [];
  const open = new Map<number, number[]>();
  steps.forEach((step, index) => {
    const actor = step.actor !== null && actors[step.actor] ? step.actor : null;
    if (step.place !== place) {
      if (actor !== null) open.delete(actor);
      return;
    }
    const going = actor === null ? undefined : open.get(actor);
    if (going) {
      going.push(index);
      return;
    }
    const group = [index];
    groups.push(group);
    if (actor !== null) open.set(actor, group);
  });
  return groups.flat();
}

function legsOf({ actors, steps, places }: Diagram): Leg[] {
  return actors.flatMap((_, actor) => {
    const own = steps.flatMap((step, index) => (step.actor === actor && places[step.place] ? [index] : []));
    return own.slice(1).map((to, index) => ({ from: own[index], to, actor }));
  });
}

const spanOf = ({ steps, packed }: Cell) => (steps.length === 0 ? 0 : 2 * DISC + (steps.length - 1) * (packed ? APART.packed : APART.flat));
const needOf = (cell: Cell) => PAD + cell.label + (cell.steps.length === 0 ? PAD : AFTER + spanOf(cell) + PAD);

function rowsOf(cells: Cell[], usable: number): Cell[][] {
  const rows: Cell[][] = [];
  for (const cell of cells) (rows[cell.row] ??= []).push(cell);
  for (let row = 0; row < rows.length; row += 1) {
    const own = rows[row].sort((a, b) => a.column - b.column);
    for (;;) {
      if (sum(own.map(needOf)) + (own.length - 1) * BETWEEN <= usable) break;
      const loose = own.filter((cell) => !cell.packed && cell.steps.length > 1);
      if (loose.length > 0) {
        loose.reduce((most, cell) => (cell.steps.length > most.steps.length ? cell : most)).packed = true;
        continue;
      }
      if (own.length === 1) break;
      const [moved] = own.splice(own.length - 1, 1);
      moved.packed = false;
      if (rows[row + 1] && rows[row].length > 0 && rows[row + 1].every(({ row: line }) => line === moved.row)) rows[row + 1].unshift(moved);
      else rows.splice(row + 1, 0, [moved]);
    }
  }
  return rows;
}

function middleOf(cells: Cell[]): number {
  const count = (column: number) => cells.filter((cell) => cell.column === column).length;
  return [2, 1, 3].reduce((best, column) => (count(column) > count(best) ? column : best));
}

function spread(rows: Cell[][], left: number, right: number): void {
  const usable = right - left;
  const centre = (left + right) / 2;
  const middle = middleOf(rows.flat());
  const usual = Math.min(WIDEST, 0.72 * usable);
  for (const own of rows) {
    if (own.length > 1) {
      const least = own.map(needOf);
      const target = Math.min(WIDEST, (usable - (own.length - 1) * BETWEEN) / own.length);
      const wanted = least.map((need) => Math.max(need, target));
      const slack = sum(wanted.map((want, index) => want - least[index]));
      const excess = Math.max(0, sum(wanted) + (own.length - 1) * BETWEEN - usable);
      const widths = wanted.map((want, index) => want - (slack > 0 ? (excess * (want - least[index])) / slack : 0));
      const gap = (usable - sum(widths)) / (own.length - 1);
      let x = left;
      own.forEach((cell, index) => {
        Object.assign(cell, { x, width: widths[index], words: x + PAD });
        x += widths[index] + gap;
      });
      continue;
    }
    const [cell] = own;
    if (cell.place.kind === "outside") {
      const inset = Math.min(centre - Math.min(usable, usual) / 2, right - needOf(cell));
      Object.assign(cell, { x: left, width: usable, words: Math.max(left, inset) + PAD });
      continue;
    }
    const even = cell.steps.length === 0 ? 0 : 2 * (PAD + cell.label + AFTER) + spanOf(cell);
    const width = Math.min(usable, Math.max(usual, needOf(cell), cell.column === middle ? even : 0));
    const x = cell.column === middle ? centre - width / 2 : cell.column < middle ? left : right - width;
    Object.assign(cell, { x, width, words: x + PAD });
  }
}

function placeStops(cells: Cell[], legs: Leg[], centre: number, cellOf: Map<number, Cell>): void {
  const offset = (cell: Cell, step: number) => cell.steps.indexOf(step) * (cell.packed ? APART.packed : APART.flat);
  const choices = new Map(
    cells
      .filter(({ steps }) => steps.length > 0)
      .map((cell) => {
        const { x, width, words, label, place } = cell;
        const reach = spanOf(cell) - 2 * DISC;
        const low = (place.kind === "outside" ? x + PAD : words) + label + AFTER + DISC;
        const high = Math.max(low, x + width - PAD - DISC - reach);
        const wanted = Math.min(high, Math.max(low, (place.kind === "outside" && width > WIDEST ? centre : x + width / 2) - reach / 2));
        const spots = [];
        for (let at = centre + Math.ceil((low - centre) / GRID) * GRID; at <= high; at += GRID) spots.push(at);
        if (spots.length === 0) spots.push(wanted);
        cell.first = spots.reduce((best, spot) => (Math.abs(spot - wanted) < Math.abs(best - wanted) ? spot : best));
        return [cell, { spots, wanted }] as const;
      }),
  );
  const near = legs.filter(({ from, to }) => Math.abs(cellOf.get(from)!.row - cellOf.get(to)!.row) === 1);
  for (let round = 0; round < 4; round += 1) {
    for (const [cell, { spots, wanted }] of choices) {
      const cost = (spot: number) => {
        let total = 0.6 * Math.abs(spot - wanted);
        for (const { from, to } of near) {
          const [a, b] = [cellOf.get(from)!, cellOf.get(to)!];
          if (a !== cell && b !== cell) continue;
          const away = Math.abs((a === cell ? spot : a.first) + offset(a, from) - (b === cell ? spot : b.first) - offset(b, to));
          if (away > 0.01) total += 24 + 0.3 * away;
        }
        return total;
      };
      cell.first = spots.reduce((best, spot) => (cost(spot) < cost(best) - 0.01 ? spot : best), cell.first);
    }
  }
  for (const cell of choices.keys()) cell.words = Math.min(cell.words, cell.first - DISC - AFTER - cell.label);
}

function routesOf(legs: Leg[], rows: Cell[][], cellOf: Map<number, Cell>, xOf: (step: number) => number, width: number): Route[] | null {
  const routes = legs.map((leg): Route => {
    const a = cellOf.get(leg.from)!.row;
    const b = cellOf.get(leg.to)!.row;
    const leave: Side = b < a ? "top" : "bottom";
    const enter: Side = b > a ? "top" : "bottom";
    return { ...leg, leave, enter, gaps: [leave === "top" ? a : a + 1, enter === "top" ? b : b + 1], a: xOf(leg.from), b: xOf(leg.to), across: NaN };
  });
  const aside = routes.map(() => ({ a: 0, b: 0 }));
  routes.forEach((into, index) => {
    const next = routes.findIndex(({ from }) => from === into.to);
    if (next < 0 || routes[next].leave !== into.enter) return;
    aside[index].b = into.a < routes[next].b ? -ASIDE : ASIDE;
    aside[next].a = -aside[index].b;
  });
  routes.forEach((route, index) => {
    const { a, b } = aside[index];
    const straight = Math.abs(route.a - route.b) < 0.01;
    route.a += a || (straight ? b : 0);
    route.b += b || (straight ? a : 0);
  });
  const upright = routes.flatMap(({ a, b, gaps }) => [
    { x: a, low: gaps[0], high: gaps[0] },
    { x: b, low: gaps[1], high: gaps[1] },
  ]);
  const long = routes.filter(({ gaps }) => gaps[0] !== gaps[1]).sort((one, two) => Math.abs(one.gaps[0] - one.gaps[1]) - Math.abs(two.gaps[0] - two.gaps[1]));
  for (const route of long) {
    const [low, high] = [Math.min(...route.gaps), Math.max(...route.gaps)];
    const passed = rows.slice(low, high).flat();
    const free = (x: number) =>
      x > EDGE - 4 &&
      x < width - EDGE + 4 &&
      !passed.some((cell) => x > cell.x - 6 && x < cell.x + cell.width + 6) &&
      !upright.some((line) => line.low <= high && line.high >= low && Math.abs(line.x - x) < LANE - 0.5 && Math.abs(line.x - x) > 0.01) &&
      !routes.some((other) => other !== route && [other.a, other.b, other.across].includes(x) && Math.min(...other.gaps) <= high && Math.max(...other.gaps) >= low);
    const choices = [route.a, route.b];
    for (let x = EDGE - 3; x < width; x += LANE / 2) choices.push(x);
    const cost = (x: number) => Math.abs(x - route.a) + Math.abs(x - route.b) + (x === route.a || x === route.b ? 0 : 20);
    const found = choices.filter(free);
    if (found.length === 0) return null;
    route.across = found.reduce((best, x) => (cost(x) < cost(best) ? x : best));
    upright.push({ x: route.across, low, high });
  }
  return routes;
}

function runsOf(routes: Route[]): Run[] {
  return routes.flatMap((route, index) => {
    const { a, b, across, gaps, leave, enter } = route;
    const run = (gap: number, from: number, to: number, first: Side, second: Side): Run[] => {
      if (Math.abs(from - to) < 0.01) return [];
      const ends = [
        { x: from, side: first },
        { x: to, side: second },
      ];
      const on = (side: Side) => ends.filter((end) => end.side === side).map(({ x }) => x);
      return [{ route: index, gap, low: Math.min(from, to), high: Math.max(from, to), above: on("bottom"), below: on("top"), lane: 0 }];
    };
    if (gaps[0] === gaps[1]) return run(gaps[0], a, b, leave, enter);
    const down = gaps[1] > gaps[0];
    return [...run(gaps[0], a, across, leave, down ? "top" : "bottom"), ...run(gaps[1], across, b, down ? "bottom" : "top", enter)];
  });
}

const close = (one: number[], two: number[]) => one.some((x) => two.some((other) => Math.abs(x - other) < NUDGE - 0.01));

function untangled(routes: Route[], xOf: (step: number) => number): Run[] {
  for (let tries = 0; tries < routes.length; tries += 1) {
    const runs = runsOf(routes);
    const knot = runs.find((run, index) => runs.slice(0, index).some((other) => other.gap === run.gap && close(run.above, other.below) && close(other.above, run.below)));
    if (!knot) break;
    const route = routes[knot.route];
    if (knot.gap === route.gaps[1]) route.b += route.b > xOf(route.to) ? -NUDGE : NUDGE;
    else route.a += route.a > xOf(route.from) ? -NUDGE : NUDGE;
  }
  return runsOf(routes);
}

function lanesIn(runs: Run[]): number {
  const left = [...runs].sort((a, b) => a.high - a.low - (b.high - b.low));
  const done: Run[] = [];
  while (left.length > 0) {
    const ready = left.findIndex((run) => !left.some((other) => other !== run && close(other.above, run.below)));
    const [run] = left.splice(Math.max(0, ready), 1);
    const meets = (other: Run) => other.low < run.high + LANE && run.low < other.high + LANE;
    run.lane = Math.max(0, ...done.filter((other) => close(other.above, run.below)).map((other) => other.lane + 1));
    while (done.some((other) => other.lane === run.lane && meets(other))) run.lane += 1;
    done.push(run);
  }
  return Math.max(0, ...runs.map(({ lane }) => lane + 1));
}

function trim(points: Point[]): Point[] {
  const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
  const distinct = points.filter((point, index) => index === 0 || !same(point.x, points[index - 1].x) || !same(point.y, points[index - 1].y));
  return distinct.filter((point, index) => {
    const before = distinct[index - 1];
    const after = distinct[index + 1];
    return !before || !after || !((same(before.x, point.x) && same(point.x, after.x)) || (same(before.y, point.y) && same(point.y, after.y)));
  });
}

const short = (value: number) => Number(value.toFixed(1));

function curve(points: Point[]): string {
  let path = `M${short(points[0].x)} ${short(points[0].y)}`;
  points.slice(1).forEach((point, index) => {
    const before = points[index];
    const after = points[index + 2];
    if (!after) {
      path += `L${short(point.x)} ${short(point.y)}`;
      return;
    }
    const reach = (other: Point) => {
      const length = Math.hypot(other.x - point.x, other.y - point.y);
      const part = Math.min(TURN, length / 2) / (length || 1);
      return `${short(point.x + (other.x - point.x) * part)} ${short(point.y + (other.y - point.y) * part)}`;
    };
    path += `L${reach(before)}Q${short(point.x)} ${short(point.y)} ${reach(after)}`;
  });
  return path;
}

function drawn(points: Point[], more: Pick<PlannedLeg, "from" | "to" | "actor" | "seen">): PlannedLeg {
  const end = points[points.length - 1];
  const before = points[points.length - 2];
  const length = Math.hypot(end.x - before.x, end.y - before.y) || 1;
  const [x, y] = [(end.x - before.x) / length, (end.y - before.y) / length];
  const back = { x: end.x - x * TIP, y: end.y - y * TIP };
  const corner = (side: number) => `${short(back.x - y * 5 * side)} ${short(back.y + x * 5 * side)}`;
  return { ...more, points, path: curve([...points.slice(0, -1), back]), tip: `M${corner(1)}L${short(end.x)} ${short(end.y)}L${corner(-1)}Z` };
}

function wallOf(rows: Cell[][], tops: number[], heights: number[], width: number, height: number): Box | null {
  const inside = rows.findIndex((own) => own.some(({ place }) => place.kind !== "outside"));
  const outside = rows.findLastIndex((own) => own.some(({ place }) => place.kind === "outside"));
  if (inside < 0 || outside < 0 || outside >= inside) return null;
  const top = isGated(rows, inside) ? tops[inside] + heights[inside] / 2 : tops[inside] - 6;
  return { x: 1.5, y: top, width: width - 3, height: height - top - 1.5 };
}

const isGated = (rows: Cell[][], row: number) => rows[row].every(({ place }) => place.kind === "gate");

function attempt(diagram: Diagram, room: number, gutter: number, names: ReadonlySet<string>): Plan | null {
  const { places, steps } = diagram;
  const others = new Set([...names, ...places.map(({ name }) => name)]);
  const spots = settle(places);
  const cells = places.map((place, index): Cell => {
    const label = Math.max(...wordsOf(place.name).map((word) => Math.min(wide(word), 12 * LETTER)));
    return { index, place, ...spots[index], steps: orderIn(diagram, index), label, packed: false, x: 0, width: 0, words: 0, first: 0 };
  });
  const side = EDGE + gutter;
  const rows = rowsOf(cells, room - 2 * side);
  rows.forEach((own, row) => own.forEach((cell) => (cell.row = row)));
  const width = Math.max(room, 2 * side + Math.max(0, ...rows.map((own) => sum(own.map(needOf)) + (own.length - 1) * BETWEEN)));
  spread(rows, side, width - side);

  const cellOf = new Map(cells.flatMap((cell) => cell.steps.map((step) => [step, cell] as const)));
  const all = legsOf(diagram);
  const within = all.filter(({ from, to }) => cellOf.get(from) === cellOf.get(to));
  const outer = all.filter((leg) => !within.includes(leg));
  placeStops(cells, outer, width / 2, cellOf);
  const xOf = (step: number) => {
    const cell = cellOf.get(step)!;
    return cell.first + cell.steps.indexOf(step) * (cell.packed ? APART.packed : APART.flat);
  };
  const routes = routesOf(outer, rows, cellOf, xOf, width);
  if (!routes) return null;
  const runs = untangled(routes, xOf);
  const lanes = Array.from({ length: rows.length + 1 }, (_, gap) => lanesIn(runs.filter((run) => run.gap === gap)));

  const shaped = cells.map((cell) => {
    const until = cell.steps.length > 0 ? cell.first - DISC - AFTER : cell.x + cell.width - PAD;
    const lines = wrap(cell.place.name, until - cell.words, others);
    const stack = cell.steps.length === 0 ? 0 : 2 * DISC + (cell.packed ? DROP : 0);
    return { lines, room: until - cell.words, need: Math.max(LOWEST, stack + 2 * PAD, lines.length * LINE + PAD) };
  });
  const heights = rows.map((own) => Math.max(...own.map(({ index }) => shaped[index].need)));

  const inside = rows.findIndex((own) => own.some(({ place }) => place.kind !== "outside"));
  const tops: number[] = [];
  const gaps: number[] = [];
  let y = 0;
  for (let row = 0; row <= rows.length; row += 1) {
    gaps.push(y);
    const outermost = row === 0 || row === rows.length;
    y += (outermost ? EDGE : ROW_GAP) + Math.max(0, lanes[row] - (outermost ? 0 : 1)) * LANE + (row > 0 && row === inside && !isGated(rows, row) ? 8 : 0);
    if (row === rows.length) break;
    tops.push(y);
    y += heights[row];
  }
  const height = y;
  const laneY = (gap: number, lane: number) => gaps[gap] + (gap === 0 ? 4 : ROW_GAP / 2 - (gap === rows.length ? 0 : 2)) + lane * LANE;

  const planned = cells.map(({ index, place, row, x, width: own, words }): PlannedPlace => {
    const { lines, room: space } = shaped[index];
    const tall = lines.length * LINE;
    return { x, y: tops[row], width: own, height: heights[row], name: place.name, kind: place.kind, lines, words: { x: words, y: tops[row] + (heights[row] - tall) / 2, width: space, height: tall } };
  });
  const stops = steps.flatMap((step, index): PlannedStop[] => {
    const cell = cellOf.get(index);
    if (!cell) return [];
    const { row, packed } = cell;
    const drop = packed ? (cell.steps.indexOf(index) % 2 === 0 ? -DROP / 2 : DROP / 2) : 0;
    return [{ step: index, place: step.place, actor: step.actor !== null && diagram.actors[step.actor] ? step.actor : null, seen: step.seen, x: xOf(index), y: tops[row] + heights[row] / 2 + drop }];
  });
  const at = new Map(stops.map((stop) => [stop.step, stop]));
  const rim = (step: number, edge: Side, x: number, clear: number) => {
    const stop = at.get(step)!;
    return stop.y + (edge === "top" ? -1 : 1) * (Math.sqrt(Math.max(0, DISC * DISC - (x - stop.x) ** 2)) + clear);
  };
  const seen = ({ from, to }: Leg) => steps[from].seen && steps[to].seen;

  const legs = [
    ...within.map((leg) => {
      const [a, b] = [at.get(leg.from)!, at.get(leg.to)!];
      const far = Math.hypot(b.x - a.x, b.y - a.y);
      const on = (part: number) => ({ x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part });
      return drawn([on(DISC / far), on(1 - (DISC + 2) / far)], { ...leg, seen: seen(leg) });
    }),
    ...routes.map((route, index) => {
      const { from, to, actor, a, b, across, gaps: ends, leave, enter } = route;
      const lane = (gap: number) => laneY(gap, runs.find((run) => run.route === index && run.gap === gap)?.lane ?? 0);
      const detour = ends[0] === ends[1] ? [] : [{ x: across, y: lane(ends[0]) }, { x: across, y: lane(ends[1]) }];
      const points = trim([{ x: a, y: rim(from, leave, a, 0) }, { x: a, y: lane(ends[0]) }, ...detour, { x: b, y: lane(ends[1]) }, { x: b, y: rim(to, enter, b, 2) }]);
      return drawn(points, { from, to, actor, seen: seen(route) });
    }),
  ].sort((a, b) => a.to - b.to);
  return { width, height, places: planned, stops, legs, wall: wallOf(rows, tops, heights, width, height) };
}

export function plan(diagram: Diagram, room: number, names: ReadonlySet<string> = new Set()): Plan {
  for (let gutters = 0; gutters < MOST_GUTTERS; gutters += 1) {
    const found = attempt(diagram, room, gutters === 0 ? 0 : LANE * gutters + 3, names);
    if (found) return found;
  }
  return attempt({ ...diagram, actors: [], steps: diagram.steps.map((step) => ({ ...step, actor: null })) }, room, 0, names)!;
}

export type Target = { picture: string } | { event: number } | { at: number };

export function targetOf(step: DiagramStep, { pictures, events }: { pictures: IncidentPicture[]; events: unknown[] }): Target {
  const shown = step.cites.find((cite): cite is Extract<Cite, { picture: string }> => "picture" in cite && pictures.some(({ token }) => token === cite.picture));
  if (shown) return { picture: shown.picture };
  const event = step.cites.find((cite): cite is Extract<Cite, { event: number }> => "event" in cite && cite.event < events.length);
  return event ?? { at: step.at };
}

export function pictureOf(step: DiagramStep, detail: IncidentDetail): IncidentPicture | undefined {
  const target = targetOf(step, detail);
  if ("picture" in target) return detail.pictures.find(({ token }) => token === target.picture);
  if (!("event" in target)) return undefined;
  const { at, until, camera } = detail.events[target.event];
  const end = until ?? detail.ended ?? Infinity;
  const during = detail.pictures.filter((picture) => picture.camera === camera && picture.at >= at - NEAR && picture.at <= end + NEAR);
  return during.sort((a, b) => Math.abs(a.at - step.at) - Math.abs(b.at - step.at))[0];
}

export function stepAt(steps: DiagramStep[], at: number, picture: string | null): number | null {
  let best: number | null = null;
  steps.forEach((step, index) => {
    if (!picture || !step.cites.some((cite) => "picture" in cite && cite.picture === picture)) return;
    if (best === null || Math.abs(step.at - at) < Math.abs(steps[best].at - at)) best = index;
  });
  if (best !== null) return best;
  const last = steps.findLastIndex((step) => step.at <= at + 0.5);
  return last < 0 ? null : last;
}
