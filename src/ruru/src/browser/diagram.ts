import type { Cite, Diagram, DiagramPlace, DiagramStep, IncidentPicture } from "../app/api";

export const DISC = 12;
const PITCH = 38;
const RAIL = 32;
const EDGE = 8;
const LINE = 18;
const LETTER = 7.9;
const OWN = 32;
const LOWEST = 50;
const WIDEST = 236;
const GUTTER = 10;
const LANE = 9;
const ROW_GAP = 24;
const TIP = 7;
const TURN = 8;
const MOST_LINES = 3;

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

interface Visit {
  actor: number;
  place: number;
  steps: number[];
  rail: number;
  enter: Side;
  leave: Side;
}

interface Cell {
  place: DiagramPlace;
  column: number;
  row: number;
  band: boolean;
  visits: Visit[];
  own: number[];
}

interface Span {
  low: number;
  high: number;
}

interface Route {
  from: Visit;
  to: Visit;
  leaves: number;
  enters: number;
  across: "none" | "from" | "to" | number;
  shift: { from: number; to: number };
  gutter: number;
}

const wordsOf = (name: string) => name.trim().split(/\s+/);
const wide = (text: string) => text.length * LETTER;

export function wrap(name: string, width: number): string[] {
  const most = Math.max(3, Math.floor(width / LETTER));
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
  if (lines.length <= MOST_LINES) return lines;
  const last = lines[MOST_LINES - 1];
  return [...lines.slice(0, MOST_LINES - 1), `${last.slice(0, most - 1)}…`];
}

function colours(spans: Span[], apart = 0): { colour: number[]; count: number[] } {
  const order = spans.map((_, index) => index).sort((a, b) => spans[a].low - spans[b].low || spans[a].high - spans[b].high);
  const colour = spans.map(() => 0);
  const count = spans.map(() => 1);
  let cluster: number[] = [];
  let reach = -Infinity;
  const close = () => {
    const used = Math.max(0, ...cluster.map((index) => colour[index] + 1));
    for (const index of cluster) count[index] = used;
    cluster = [];
  };
  for (const index of order) {
    const { low, high } = spans[index];
    if (low > reach + apart) {
      close();
      reach = -Infinity;
    }
    const taken = new Set(cluster.filter((other) => spans[other].high + apart >= low).map((other) => colour[other]));
    while (taken.has(colour[index])) colour[index] += 1;
    cluster.push(index);
    reach = Math.max(reach, high);
  }
  close();
  return { colour, count };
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
  const ranked = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
  const columns = ranked(spots.map(({ column }) => column));
  const rows = ranked(spots.map(({ row }) => row));
  return spots.map(({ column, row }) => ({ column: columns.indexOf(column), row: rows.indexOf(row) }));
}

function visitsOf(diagram: Diagram, spots: { row: number }[]): Visit[][] {
  return diagram.actors.map((_, actor) => {
    const visits: Visit[] = [];
    diagram.steps.forEach((step, index) => {
      if (step.actor !== actor || !diagram.places[step.place]) return;
      const last = visits[visits.length - 1];
      if (last?.place === step.place) last.steps.push(index);
      else visits.push({ actor, place: step.place, steps: [index], rail: 0, enter: "top", leave: "bottom" });
    });
    const row = (visit: Visit) => spots[visit.place].row;
    visits.forEach((visit, index) => {
      const before = visits[index - 1];
      const after = visits[index + 1];
      const enter: Side = before && row(before) >= row(visit) ? "bottom" : "top";
      const leave: Side = after && row(after) < row(visit) ? "top" : "bottom";
      visit.enter = enter;
      visit.leave = leave;
      if (visit.steps.length === 1) return;
      if (before) visit.leave = enter === "top" ? "bottom" : "top";
      else visit.enter = leave === "top" ? "bottom" : "top";
    });
    return visits;
  });
}

function routesOf(visits: Visit[][], cells: Cell[], columns: number): Route[] {
  const clear = (column: number, low: number, high: number) => !cells.some((cell) => cell.row >= low && cell.row < high && (cell.band || cell.column === column));
  const routes: Route[] = [];
  for (const own of visits) {
    own.slice(1).forEach((to, index) => {
      const from = own[index];
      const a = cells[from.place];
      const b = cells[to.place];
      const leaves = a.row + (from.leave === "bottom" ? 1 : 0);
      const enters = b.row + (to.enter === "bottom" ? 1 : 0);
      const low = Math.min(leaves, enters);
      const high = Math.max(leaves, enters);
      let across: Route["across"] = "none";
      if (low !== high) {
        if (clear(a.column, low, high)) across = "from";
        else if (clear(b.column, low, high)) across = "to";
        else {
          const banded = cells.some((cell) => cell.band && cell.row >= low && cell.row < high);
          const choices = banded ? [0, columns] : Array.from({ length: columns + 1 }, (_, gutter) => gutter);
          const far = (gutter: number) => Math.abs(gutter - a.column - 0.3) + Math.abs(gutter - b.column - 0.3);
          across = choices.reduce((best, gutter) => (far(gutter) < far(best) ? gutter : best));
        }
      }
      routes.push({ from, to, leaves, enters, across, shift: { from: 0, to: 0 }, gutter: 0 });
    });
  }
  return routes;
}

const shared = (route: Route, cells: Cell[]) => route.leaves === route.enters && cells[route.from.place].column === cells[route.to.place].column && route.from.rail === route.to.rail;

function spread(routes: Route[], cells: Cell[]): void {
  const uses = new Map<string, (Span & { set: (shift: number) => void })[]>();
  const claim = (visit: Visit, low: number, high: number, set: (shift: number) => void) => {
    const key = `${cells[visit.place].column} ${visit.rail}`;
    uses.set(key, [...(uses.get(key) ?? []), { low, high, set }]);
  };
  for (const route of routes) {
    const { from, to, leaves, enters, across, shift } = route;
    const low = Math.min(leaves, enters);
    const high = Math.max(leaves, enters);
    const sameRail = cells[from.place].column === cells[to.place].column && from.rail === to.rail;
    if (shared(route, cells) || (sameRail && (across === "from" || across === "to"))) {
      claim(from, low, high, (by) => {
        shift.from = by;
        shift.to = by;
      });
      continue;
    }
    claim(from, across === "from" ? low : leaves, across === "from" ? high : leaves, (by) => (shift.from = by));
    claim(to, across === "to" ? low : enters, across === "to" ? high : enters, (by) => (shift.to = by));
  }
  for (const spans of uses.values()) {
    const { colour, count } = colours(spans);
    spans.forEach((span, index) => {
      const apart = Math.min(LANE - 1, 19 / Math.max(1, count[index] - 1));
      span.set((colour[index] - (count[index] - 1) / 2) * apart);
    });
  }
}

function gutters(routes: Route[], columns: number): number[] {
  return Array.from({ length: columns + 1 }, (_, gutter) => {
    const own = routes.filter(({ across }) => across === gutter);
    const { colour } = colours(own.map(({ leaves, enters }) => ({ low: Math.min(leaves, enters), high: Math.max(leaves, enters) })));
    own.forEach((route, index) => (route.gutter = colour[index]));
    const lanes = Math.max(0, ...colour.map((lane) => lane + 1));
    const inner = gutter > 0 && gutter < columns;
    return (inner ? GUTTER : 0) + (lanes ? lanes * LANE + (inner ? 0 : 6) : 0);
  });
}

function trim(points: Point[]): Point[] {
  const distinct = points.filter((point, index) => index === 0 || Math.abs(point.x - points[index - 1].x) > 0.01 || Math.abs(point.y - points[index - 1].y) > 0.01);
  return distinct.filter((point, index) => {
    const before = distinct[index - 1];
    const after = distinct[index + 1];
    if (!before || !after) return true;
    return !((Math.abs(before.x - point.x) < 0.01 && Math.abs(point.x - after.x) < 0.01) || (Math.abs(before.y - point.y) < 0.01 && Math.abs(point.y - after.y) < 0.01));
  });
}

const near = (value: number) => Number(value.toFixed(1));

function curve(points: Point[]): string {
  let path = `M${near(points[0].x)} ${near(points[0].y)}`;
  points.slice(1).forEach((point, index) => {
    const before = points[index];
    const after = points[index + 2];
    if (!after) {
      path += `L${near(point.x)} ${near(point.y)}`;
      return;
    }
    const reach = (other: Point) => {
      const length = Math.hypot(other.x - point.x, other.y - point.y);
      const part = Math.min(TURN, length / 2) / (length || 1);
      return `${near(point.x + (other.x - point.x) * part)} ${near(point.y + (other.y - point.y) * part)}`;
    };
    path += `L${reach(before)}Q${near(point.x)} ${near(point.y)} ${reach(after)}`;
  });
  return path;
}

function leg(points: Point[], more: Pick<PlannedLeg, "from" | "to" | "actor" | "seen">): PlannedLeg {
  const end = points[points.length - 1];
  const down = end.y > points[points.length - 2].y ? 1 : -1;
  const back = end.y - down * TIP;
  const line = [...points.slice(0, -1), { x: end.x, y: back }];
  return { ...more, points, path: curve(line), tip: `M${near(end.x - 5)} ${near(back)}L${near(end.x)} ${near(end.y)}L${near(end.x + 5)} ${near(back)}Z` };
}

export function plan(diagram: Diagram, room: number): Plan {
  const { places, steps } = diagram;
  const spots = settle(places);
  const columns = Math.max(1, ...spots.map(({ column }) => column + 1));
  const rows = Math.max(1, ...spots.map(({ row }) => row + 1));
  const visits = visitsOf(diagram, spots);
  const cells = places.map((place, index): Cell => {
    const { column, row } = spots[index];
    const alone = spots.filter((spot) => spot.row === row).length === 1;
    const own = visits.flat().filter((visit) => visit.place === index).sort((a, b) => a.steps[0] - b.steps[0]);
    own.forEach((visit, rail) => (visit.rail = rail));
    const itself = steps.map((_, step) => step).filter((step) => steps[step].place === index && !diagram.actors[steps[step].actor ?? -1]);
    return { place, column, row, band: place.kind === "outside" && alone, visits: own, own: itself };
  });
  const routes = routesOf(visits, cells, columns);
  spread(routes, cells);
  const between = gutters(routes, columns);

  const railsWide = (cell: Cell) => (cell.visits.length > 0 ? EDGE + cell.visits.length * RAIL : EDGE + 4);
  const longest = (cell: Cell) => Math.max(cell.own.length > 0 ? OWN : 0, ...wordsOf(cell.place.name).map((word) => Math.min(wide(word), 12 * LETTER)));
  const least = Array.from({ length: columns }, (_, column) => Math.max(56, ...cells.filter((cell) => cell.column === column).map((cell) => railsWide(cell) + (cell.band ? 4 : longest(cell) + EDGE))));
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const bands = cells.filter((cell) => cell.band);
  const base = 2 * EDGE + sum(between);
  const beside = Math.max(0, ...bands.map((cell) => Math.min(...[sum(least.slice(0, cell.column)), sum(least.slice(cell.column))].map(() => railsWide(cell) + longest(cell) + 2 * EDGE))));
  const width = Math.max(room, base + sum(least), base + beside);
  const target = Math.min(WIDEST, (width - base) / columns);
  const wanted = least.map((need) => Math.max(need, target));
  const excess = Math.max(0, base + sum(wanted) - width);
  const slack = sum(wanted.map((want, column) => want - least[column]));
  const widths = wanted.map((want, column) => want - (slack > 0 ? (excess * (want - least[column])) / slack : 0));

  const left = EDGE + between[0];
  const right = width - EDGE - between[columns];
  const inner = sum(widths) + sum(between.slice(1, -1));
  const lefts: number[] = [];
  let x = left + (right - left - inner) / 2;
  widths.forEach((own, column) => {
    lefts.push(x);
    x += own + (column < columns - 1 ? between[column + 1] : 0);
  });
  const railX = (visit: Visit) => lefts[cells[visit.place].column] + EDGE + DISC + visit.rail * RAIL;
  const gutterX = (gutter: number, lane: number) => {
    if (gutter === 0) return EDGE + 5 + lane * LANE;
    if (gutter === columns) return width - EDGE - 5 - lane * LANE;
    return lefts[gutter] - GUTTER / 2 - 5 - lane * LANE + 2;
  };

  const shaped = cells.map((cell) => {
    const from = cell.band ? left : lefts[cell.column];
    const until = cell.band ? right : from + widths[cell.column];
    const after = lefts[cell.column] + railsWide(cell);
    const before = lefts[cell.column] - EDGE;
    const need = longest(cell);
    const toRight = !cell.band || until - EDGE - after >= need || until - after >= before - from;
    const start = toRight ? after : from + EDGE;
    const space = (toRight ? until - EDGE : before) - start;
    const lines = wrap(cell.place.name, space);
    const perRow = Math.max(1, Math.floor(space / OWN));
    const tall = lines.length * LINE + Math.ceil(cell.own.length / perRow) * OWN;
    const stack = Math.max(0, ...cell.visits.map((visit) => (visit.steps.length - 1) * PITCH + 2 * DISC));
    return { from, until, start, space, lines, perRow, tall, need: Math.max(LOWEST, Math.max(stack, tall) + 2 * EDGE + 4) };
  });
  const heights = Array.from({ length: rows }, (_, row) => Math.max(LOWEST, ...shaped.filter((_, index) => cells[index].row === row).map(({ need }) => need)));

  const xOf = (route: Route) => {
    const from = railX(route.from) + route.shift.from;
    const to = railX(route.to) + route.shift.to;
    let across = from;
    if (route.across === "to") across = to;
    else if (typeof route.across === "number") across = gutterX(route.across, route.gutter);
    return { from, to, across };
  };
  const runs = routes.flatMap((route, index) => {
    const { from, to, across } = xOf(route);
    const run = (gap: number, a: number, b: number) => (Math.abs(a - b) < 0.01 ? [] : [{ route: index, gap, low: Math.min(a, b), high: Math.max(a, b), lane: 0 }]);
    return route.leaves === route.enters ? run(route.leaves, from, to) : [...run(route.leaves, from, across), ...run(route.enters, across, to)];
  });
  const lanes = Array.from({ length: rows + 1 }, (_, gap) => {
    const own = runs.filter((run) => run.gap === gap);
    const { colour } = colours(own, LANE);
    own.forEach((run, index) => (run.lane = colour[index]));
    return Math.max(0, ...colour.map((lane) => lane + 1));
  });

  const firstInside = Math.min(...cells.filter(({ place }) => place.kind !== "outside").map(({ row }) => row));
  const lastOutside = Math.max(-1, ...cells.filter(({ place }) => place.kind === "outside").map(({ row }) => row));
  const walled = Number.isFinite(firstInside) && lastOutside >= 0 && lastOutside < firstInside;
  const gated = walled && cells.filter(({ row }) => row === firstInside).every(({ place }) => place.kind === "gate");

  const tops: number[] = [];
  const gaps: number[] = [];
  let y = 0;
  for (let row = 0; row <= rows; row += 1) {
    gaps.push(y);
    const outer = row === 0 || row === rows;
    y += (outer ? EDGE : ROW_GAP) + Math.max(0, lanes[row] - (outer ? 0 : 1)) * LANE + (walled && !gated && row === firstInside ? 8 : 0);
    if (row === rows) break;
    tops.push(y);
    y += heights[row];
  }
  const height = y + (walled ? 6 : 0);
  const laneY = (gap: number, lane: number) => gaps[gap] + (gap === 0 ? 4 : ROW_GAP / 2 - (gap === rows ? 0 : 2)) + lane * LANE;

  const planned = cells.map((cell, index): PlannedPlace => {
    const { from, until, start, space, lines, tall } = shaped[index];
    const top = tops[cell.row];
    const tallness = heights[cell.row];
    return { x: from, y: top, width: until - from, height: tallness, name: cell.place.name, kind: cell.place.kind, lines, words: { x: start, y: top + (tallness - tall) / 2, width: space, height: lines.length * LINE } };
  });

  const stops: PlannedStop[] = steps.flatMap((step, index): PlannedStop[] => {
    const cell = cells[step.place];
    if (!cell) return [];
    const { place, actor, seen } = step;
    const own = cell.own.indexOf(index);
    const box = planned[place];
    if (own >= 0) {
      const { perRow } = shaped[place];
      return [{ step: index, place, actor: null, seen, x: box.words.x + OWN / 2 + (own % perRow) * OWN, y: box.words.y + box.words.height + OWN / 2 + 1 + Math.floor(own / perRow) * OWN }];
    }
    const visit = cell.visits.find((item) => item.steps.includes(index));
    if (!visit) return [];
    const place2 = visit.steps.indexOf(index);
    const down = visit.steps.length === 1 || visit.enter === "top";
    const order = down ? place2 : visit.steps.length - 1 - place2;
    return [{ step: index, place, actor, seen, x: railX(visit), y: box.y + box.height / 2 + (order - (visit.steps.length - 1) / 2) * PITCH }];
  });
  const stopOf = new Map(stops.map((stop) => [stop.step, stop]));
  const at = (step: number) => stopOf.get(step) as PlannedStop;
  const rim = (step: number, side: Side, shift: number, clear: number): number => at(step).y + (side === "top" ? -1 : 1) * (Math.sqrt(DISC * DISC - shift * shift) + clear);

  const legs = [
    ...visits.flat().flatMap((visit) =>
      visit.steps.slice(1).map((to, index) => {
        const from = visit.steps[index];
        const down = at(to).y > at(from).y;
        const points = [
          { x: at(from).x, y: rim(from, down ? "bottom" : "top", 0, 0) },
          { x: at(to).x, y: rim(to, down ? "top" : "bottom", 0, 2) },
        ];
        return leg(points, { from, to, actor: visit.actor, seen: steps[from].seen && steps[to].seen });
      }),
    ),
    ...routes.map((route, index) => {
      const from = route.from.steps[route.from.steps.length - 1];
      const to = route.to.steps[0];
      const { from: a, to: b, across } = xOf(route);
      const lane = (gap: number) => laneY(gap, runs.find((run) => run.route === index && run.gap === gap)?.lane ?? 0);
      const points = trim([
        { x: a, y: rim(from, route.from.leave, route.shift.from, 0) },
        { x: a, y: lane(route.leaves) },
        ...(route.leaves === route.enters ? [] : [{ x: across, y: lane(route.leaves) }, { x: across, y: lane(route.enters) }]),
        { x: b, y: lane(route.enters) },
        { x: b, y: rim(to, route.to.enter, route.shift.to, 2) },
      ]);
      return leg(points, { from, to, actor: route.from.actor, seen: steps[from].seen && steps[to].seen });
    }),
  ].sort((a, b) => a.to - b.to);

  let wall: Box | null = null;
  if (walled) {
    const top = gated ? tops[firstInside] + heights[firstInside] / 2 : tops[firstInside] - 6;
    wall = { x: 1.5, y: top, width: width - 3, height: height - top - 1.5 };
  }
  return { width, height, places: planned, stops, legs, wall };
}

export type Target = { picture: string } | { event: number } | { at: number };

export function targetOf(step: DiagramStep, { pictures, events }: { pictures: IncidentPicture[]; events: unknown[] }): Target {
  const shown = step.cites.find((cite): cite is Extract<Cite, { picture: string }> => "picture" in cite && pictures.some(({ token }) => token === cite.picture));
  if (shown) return { picture: shown.picture };
  const event = step.cites.find((cite): cite is Extract<Cite, { event: number }> => "event" in cite && cite.event < events.length);
  return event ?? { at: step.at };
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
