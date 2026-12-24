import type { Layout } from "../layout";
import { GAP, LABEL, layLanes, type Clock, type Lane } from "./lanes";
import type { IncidentStory, Source } from "./model";
import { across, elbows, type Path, type Point } from "./paths";
import { linesOf, midX, midY, WIDE, type Box, type Measure, type Room, type Rows } from "./room";
import { clamp } from "./time";

export type SourceLook = "wide" | "low" | "tall" | "slim";

export interface PlacedSource {
  source: Source;
  box: Box;
  look: SourceLook;
  short: boolean;
  lines: number;
}

export interface Docked {
  view: Box;
  rows: Rows;
  tight: boolean;
  trunk: { box: Box; tone: "alarm" | "accent"; lit: number }[];
  wire: Box | null;
}

export interface Plan {
  shape: "columns" | "beside" | "above" | "upright" | "docked";
  width: number;
  height: number;
  monitor: Box;
  sources: PlacedSource[];
  hub: { x: number; y: number; r: number; told: boolean } | null;
  lanes: Lane[];
  clocks: Clock[];
  ai: Box;
  looks: Box & { side: "left" | "right" | "under" };
  report: Box | null;
  answer: Box;
  paths: ReadonlyMap<string, Path>;
  docked: Docked | null;
}

const SPARK = 0.3;
const LINE = 17.7;
const TOLD = 134;

const longest = (names: string[], measure: Measure, size: number, weight: number) => Math.max(...names.map((name) => measure(name, size, weight)));
const words = (names: string[]) => names.flatMap((name) => name.split(" "));

function namesWidth({ tracks }: IncidentStory, { measure }: Room, low: number, high: number): number {
  return clamp(longest(tracks.map(({ name }) => name), measure, 14, 620) + 15, low, high);
}

interface Ends {
  ai: Box;
  looks: Plan["looks"];
  report: Box | null;
  answer: Box;
  aiX: number;
  aiY: number;
  between: Path;
}

function layEnds(story: IncidentStory, { scale }: Room, area: Box, rising: boolean, gap: number): Ends {
  const { x, y, w, h } = area;
  const answered = story.answer ? clamp(h * 0.24, (h < 230 ? 58 : 68) * scale, 88 * scale) : 104 * scale;
  const owl = Math.max(48, Math.min(clamp(h * 0.25, h < 230 ? 48 : 58, gap > 12 ? 150 : 108), (w - 12 - TOLD * scale) / 1.5));
  const report = story.report ? clamp(h - answered - owl - gap * 2, h < 230 ? 70 : 82, 460 * scale) : 0;
  const reportRoom = report ? report + gap : 0;
  const answerY = rising ? y : y + owl + gap + reportRoom;
  const reportY = rising ? y + answered + gap : y + owl + gap;
  const owlY = rising ? y + h - owl : y;
  const owlWide = owl * 1.5;
  const owlX = rising ? x + w - owlWide : x;
  const aiX = owlX + owlWide / 2;
  return {
    ai: { x: owlX, y: owlY, w: owlWide, h: owl },
    looks: { x: rising ? x : owlX + owlWide + 12, y: owlY, w: w - owlWide - 12, h: owl, side: rising ? "right" : "left" },
    report: report ? { x, y: reportY, w, h: report } : null,
    answer: { x, y: answerY, w, h: answered },
    aiX,
    aiY: owlY + owl / 2,
    between: rising ? elbows([[aiX, owlY + 4], [aiX, reportY + report]]) : elbows([[aiX, owlY + owl - 4], [aiX, reportY]]),
  };
}

type Routes = (lane: Lane) => Point[];

function wire(story: IncidentStory, lanes: Lane[], parts: { source?: (index: number) => Path | null; into: (lane: Lane) => Path; toAi: Routes; toReport: Routes; between: Path; toAnswer: Path }): Map<string, Path> {
  const paths = new Map<string, Path>();
  story.sources.forEach(({ key }, index) => {
    const path = parts.source?.(index);
    if (path) paths.set(`${key}>hub`, path);
  });
  for (const lane of lanes) {
    const { key } = lane.track;
    paths.set(`hub>${key}`, parts.into(lane));
    const looked = story.links.find((link) => link.from === key && link.to === "ai");
    if (looked) {
      const from = Math.min(looked.origin === null ? lane.to : lane.x(looked.origin), lane.to);
      const path = elbows([[from, lane.wire], ...parts.toAi(lane).slice(1)]);
      paths.set(looked.key, { ...path, hidden: (lane.to - from) / path.length });
    }
    paths.set(`${key}>report`, elbows(parts.toReport(lane)));
  }
  paths.set("ai>report", parts.between);
  paths.set("hub>answer", parts.toAnswer);
  return paths;
}

const TALLEST = 4;
const NAME = 19;

function linesIn(height: number, look: SourceLook, short: boolean, scale: number): number {
  const rest = look === "tall" ? 76 * scale : look === "low" ? 6 + 15 * scale : 20 + (short ? 16 : 32) * scale;
  return clamp(Math.floor((height - rest) / (NAME * scale)), 1, TALLEST);
}

function stepFor(sources: Source[], width: number, { measure, scale }: Room): number {
  const lines = Math.max(...sources.map(({ name }) => linesOf(name, width - 80, 16, 660, measure)));
  return Math.max(108 * scale, 32 + (32 + NAME * Math.min(TALLEST, lines)) * scale + 2);
}

function stackSources(sources: Source[], x: number, middle: number, width: number, step: number, look: SourceLook, short: boolean, scale: number): PlacedSource[] {
  const top = middle - (sources.length * step - 12) / 2;
  return sources.map((source, index) => ({ source, look, short, lines: linesIn(step - 12, look, short, scale), box: { x, y: top + index * step, w: width, h: step - 12 } }));
}

function besideHub(sources: PlacedSource[], hub: { x: number; y: number; r: number }) {
  return (index: number) => across([sources[index].box.x + sources[index].box.w, midY(sources[index].box)], [hub.x - hub.r, hub.y]);
}

function upright(story: IncidentStory, room: Room): Plan {
  const { width, height, measure } = room;
  const pad = 16;
  const monitor = { x: pad, y: 10, w: width - pad * 2, h: ((width - pad * 2) * 9) / 16 };
  const row = { y: 10 + monitor.h + 14, h: 112 };
  const gutter = row.y + row.h + 13;
  const top = gutter + 28;
  const bottom = height - 10;
  const near = width - 28;
  const far = width - 10;
  const ai: Box = { x: far - 26 - 132, y: row.y + row.h / 2 - 44, w: 132, h: 88 };
  const told = 156;
  const answerWide = story.answer ? clamp(width * 0.24, 196, 250) : 264;
  const reportX = pad + (story.report ? answerWide + 14 : 0);
  const reportWide = ai.x - told - 18 - reportX;
  const report = story.report ? { x: reportX, y: row.y, w: reportWide, h: row.h } : null;
  const answer = { x: pad, y: row.y, w: story.report ? answerWide : Math.min(360, reportWide), h: row.h };
  const { sources } = story;
  const names = clamp(longest(words(sources.map(({ name }) => name)), measure, 15, 700) + 34, 140, 170);
  const hub = { x: pad + names + 32, y: (top + bottom) / 2 - 8, r: 16, told: false };
  const step = Math.min(140, (bottom - top) / sources.length);
  const placed = stackSources(sources, pad, hub.y, names, step, step - 12 >= 112 ? "tall" : step - 12 < 62 ? "low" : "wide", true, room.scale);
  const x = hub.x + 46;
  const { lanes, clocks } = layLanes(story, room, { x, r: 17, start: x + 30, names: 0, end: width - 58, top, bottom, tall: true });
  const down = Math.min(hub.x, pad + answer.w - 24);
  return {
    shape: "upright",
    width,
    height,
    monitor,
    sources: placed,
    hub,
    lanes,
    clocks,
    ai,
    looks: { x: ai.x - told - 2, y: row.y, w: told - 6, h: row.h, side: "right" },
    report,
    answer,
    docked: null,
    paths: wire(story, lanes, {
      source: besideHub(placed, hub),
      into: (lane) => across([hub.x + hub.r, hub.y], [x - lane.camera.r, lane.camera.y]),
      toAi: (lane) => [[lane.to, lane.wire], [far, lane.wire], [far, midY(ai)], [ai.x + ai.w - 6, midY(ai)]],
      toReport: (lane) => [[lane.to, lane.wire + 4], [near, lane.wire + 4], [near, gutter], [reportX + reportWide / 2, gutter], [reportX + reportWide / 2, row.y + row.h]],
      between: elbows([[ai.x + 4, row.y + row.h - 13], [reportX + reportWide, row.y + row.h - 13]]),
      toAnswer: elbows([[hub.x, hub.y - hub.r], [hub.x, gutter + 4], [down, gutter + 4], [down, row.y + row.h]], 8),
    }),
  };
}

function lanesNeed(story: IncidentStory, { width, scale }: Room, desk: boolean): number {
  const most = Math.max(1, ...story.tracks.map(({ shots }) => shots.length));
  const picture = clamp(width / Math.min(most, desk ? 8 : 6) - GAP, 110, desk ? 330 : 200) / WIDE;
  return picture + LABEL * scale + 62 + (story.tracks.length - 1) * (desk ? 84 : 66);
}

const creased = ({ width, height }: Room) => width >= 700 && width <= 900 && height <= 860;

function above(story: IncidentStory, room: Room, desk = false): Plan {
  const { width, height, measure, scale } = room;
  const count = story.tracks.length;
  const { sources } = story;
  const pad = desk ? 36 : 16;
  const between = desk ? 28 : 16;
  const lone = story.tracks.filter(({ shots }) => shots.length > 0).length <= 1;
  const names = desk
    ? clamp(width * 0.13, 184, 280)
    : clamp(longest(words(sources.map(({ name }) => name)), measure, 15, 700) + 30, 136, 170) + (sources.length > 2 ? 46 : 0);
  const reach = desk ? 58 : 30;
  const hub = { x: pad + names + reach, y: 0, r: desk ? 24 : 15, told: desk };
  const x = hub.x + (desk ? 72 : 42);
  const r = desk ? 19 : count > 7 ? 13 : 15;
  const end = width - (desk ? 78 : 54);
  const start = x + (desk ? 32 : 24);
  const wanted = Math.max(lanesNeed(story, { ...room, width: end - start }, desk), sources.length * (desk ? 84 : 64) * scale);
  const gutters = 10 + 14 + 26 + 8 + (desk ? 16 : 0);
  const share = count > 7 ? 0.36 : count > 4 ? 0.42 : 0.47;
  const beside = desk ? clamp(width * 0.3, 360, 700) : width < 740 ? 222 : 250;
  const tallest = lone ? Math.max(height * share, height - gutters - wanted) : height * share;
  const high = Math.min(((width - pad * 2 - between - beside) * 9) / 16, tallest);
  const monitor = { x: pad, y: 10, w: high * WIDE, h: high };
  const endsX = pad + monitor.w + between;
  const endsWide = width - pad - endsX - 4;
  const least = story.answer ? (story.report ? 212 : 140) : story.report ? 262 : 180;
  const endsHigh = Math.max(high, Math.min(Math.max(214, height - count * 52 - 60), least));
  const ends = layEnds(story, room, { x: endsX, y: 10, w: endsWide, h: endsHigh }, true, desk ? 16 : 10);
  const gutter = 10 + endsHigh + 14;
  const top = gutter + 26 + (desk ? 6 : 0);
  const bottom = Math.max(height, top + Math.max(count * 26, sources.length * 64)) - 8 - (desk ? 10 : 0);
  hub.y = (top + bottom) / 2;
  const tall = !desk && (bottom - top) / sources.length >= 136;
  const step = Math.min(tall ? 140 : desk ? stepFor(sources, names, room) : 100, (bottom - top) / sources.length);
  const placed = stackSources(sources, pad, hub.y, names, step, tall ? "tall" : step - 12 < 62 ? "low" : "wide", !desk || step < 96, scale);
  const { lanes, clocks } = layLanes(story, room, { x, r, start, names: namesWidth(story, room, 70, 140), end, top, bottom, desk, most: lone && desk ? 330 : undefined, crease: room.layout === "top" && creased(room) && story.moments.length > 1 ? width / 2 : undefined });
  const near = width - 26;
  const far = width - 9;
  const report = ends.report ?? ends.answer;
  return {
    shape: "above",
    width,
    height: bottom + 8 + (desk ? 10 : 0),
    monitor,
    sources: placed,
    hub,
    lanes,
    clocks,
    ...ends,
    docked: null,
    paths: wire(story, lanes, {
      source: besideHub(placed, hub),
      into: (lane) => across([hub.x + hub.r, hub.y], [x - lane.camera.r, lane.camera.y]),
      toAi: (lane) => [[lane.to, lane.wire], [near, lane.wire], [near, gutter], [ends.aiX, gutter], [ends.aiX, ends.ai.y + ends.ai.h - 2]],
      toReport: (lane) => [[lane.to, lane.wire + 4], [far, lane.wire + 4], [far, midY(report)], [report.x + report.w, midY(report)]],
      between: ends.between,
      toAnswer: elbows([[hub.x, hub.y - hub.r - (desk ? 40 : 0)], [hub.x, gutter], [7, gutter], [7, 4], [endsX + endsWide / 2, 4], [endsX + endsWide / 2, ends.answer.y]], 10),
    }),
  };
}

function trunkOf(placed: PlacedSource[], columns: number, x: number, bottom: number) {
  return (index: number): Path => {
    const { box } = placed[index];
    const middle = midY(box);
    const last = box.y + box.h >= bottom - 1;
    if (box.x < x) return last ? elbows([[x, middle], [x, bottom + 12]]) : elbows([[x - 12, middle], [x - 12, middle + box.h / 2 + 8]]);
    return elbows([[box.x + 30, middle], [box.x + 30, bottom + 9], [x, bottom + 9], [x, bottom + 14]], columns > 1 ? 10 : 6);
  };
}

interface Grid {
  columns: number;
  x: number;
  y: number;
  width: number;
  least: number;
  most?: number;
  short: boolean;
}

function gridSources(sources: Source[], { columns, x, y, width, least, most = 3, short }: Grid, { measure, scale }: Room): { placed: PlacedSource[]; bottom: number } {
  const text = width - (least < 50 ? 62 : 68);
  const placed: PlacedSource[] = [];
  let top = y;
  for (let row = 0; row < sources.length; row += columns) {
    const mine = sources.slice(row, row + columns);
    const lines = Math.min(most, Math.max(...mine.map(({ name }) => linesOf(name, text, 15, 660, measure))));
    const height = Math.max(least, (lines * LINE + 17) * scale + 11);
    mine.forEach((source, index) => placed.push({ source, look: height < 62 ? "low" : "wide", short, lines, box: { x: x + index * (width + 8), y: top, w: width, h: height } }));
    top += height + 8;
  }
  return { placed, bottom: top - 8 };
}

function slimSources(sources: Source[], x: number, y: number, width: number): { placed: PlacedSource[]; bottom: number } {
  const placed = sources.map((source, index): PlacedSource => ({ source, look: "slim", short: true, lines: 1, box: { x, y: y + index * TOUCH, w: width, h: TOUCH - 6 } }));
  return { placed, bottom: y + sources.length * TOUCH - 6 };
}

function columns(story: IncidentStory, room: Room, desk: boolean): Plan {
  const { width, height, measure, scale } = room;
  const count = story.tracks.length;
  const { sources } = story;
  const pad = desk ? 36 : 16;
  const top = desk ? 36 : 10;
  const few = count <= 2;
  const right = desk ? clamp(width * (few ? (width < 1700 ? 0.345 : 0.375) : 0.31), 380, width > 2200 ? 1060 : few ? 760 : 660) : clamp(width * (few ? 0.42 : count > 7 ? 0.34 : 0.38), count > 7 ? 292 : 320, 540);
  const need = (story.report ? (desk ? 330 : 262) : desk ? 240 : 200) * scale;
  const high = Math.min((right * 9) / 16, height - top - 24 - need);
  const endsX = width - pad - right;
  const monitor = { x: endsX + (right - high * WIDE) / 2, y: top, w: high * WIDE, h: high };
  const endsY = top + high + 16;
  const ends = layEnds(story, room, { x: endsX, y: endsY, w: right, h: height - 24 - endsY }, false, desk ? 16 : 11);
  const near = endsX - 20;
  const far = endsX - 34;
  const report = ends.report ?? ends.answer;
  const routes = {
    toAi: (lane: Lane): Point[] => [[lane.to, lane.wire], [near, lane.wire], [near, ends.aiY], [endsX + 6, ends.aiY]],
    toReport: (lane: Lane): Point[] => [[lane.to, lane.wire + 4], [far, lane.wire + 4], [far, midY(report)], [endsX, midY(report)]],
    between: ends.between,
  };
  const shared = { width, height, monitor, ...ends, docked: null };
  if (desk) {
    const wide = clamp(width * 0.134, 184, 280);
    const bottom = height - 34;
    const hub = { x: pad + wide + 58, y: (top + 2 + bottom) / 2, r: 26, told: true };
    const x = hub.x + 78;
    const step = Math.min(stepFor(sources, wide, room), (bottom - top - 2) / sources.length);
    const placed = stackSources(sources, pad, hub.y, wide, step, step - 12 < 62 ? "low" : "wide", step < 96, scale);
    const { lanes, clocks } = layLanes(story, room, { desk, middle: hub.y, top: top + 2, bottom, x, r: count > 7 ? 17 : 20, start: x + 32, names: namesWidth(story, room, 90, 150 * scale), end: endsX - 62 });
    const answer = ends.answer;
    return {
      ...shared,
      shape: "columns",
      sources: placed,
      hub,
      lanes,
      clocks,
      paths: wire(story, lanes, {
        ...routes,
        source: besideHub(placed, hub),
        into: (lane) => across([hub.x + hub.r, hub.y], [x - lane.camera.r, lane.camera.y]),
        toAnswer: elbows([[hub.x, hub.y + hub.r], [hub.x, height - 10], [midX(answer), height - 10], [midX(answer), answer.y + answer.h]], 18),
      }),
    };
  }
  const roomy = endsX - 52 - pad;
  let across_ = 1;
  if (sources.length > 2) across_ = clamp(Math.floor(roomy / 196), 2, 3);
  else if (sources.length > 1 && sources.every(({ name }) => measure(name, 16, 700) < (roomy - 8) / 2 - 74)) across_ = 2;
  const wide = across_ > 1 ? (roomy - 8 * (across_ - 1)) / across_ : Math.min(roomy, 380);
  const { placed, bottom: under } = gridSources(sources, { columns: across_, x: pad, y: top, width: wide, least: 56, short: across_ > 1 }, room);
  const trunk = pad + 20;
  const x = trunk + 34;
  const { lanes, clocks } = layLanes(story, room, { x, r: count > 7 ? 14 : 16, start: x + 26, names: namesWidth(story, room, 70, 140), end: endsX - 52, top: under + 34, bottom: height - 20 });
  return {
    ...shared,
    shape: "beside",
    sources: placed,
    hub: null,
    lanes,
    clocks,
    paths: wire(story, lanes, {
      ...routes,
      source: trunkOf(placed, across_, trunk, under),
      into: (lane) => elbows([[trunk, under], [trunk, lane.camera.y], [x - lane.camera.r, lane.camera.y]], 13),
      toAnswer: elbows([[trunk - 8, under], [trunk - 8, height - 8], [near, height - 8], [near, midY(ends.answer)], [endsX, midY(ends.answer)]], 12),
    }),
  };
}

const COMFORTABLE = 112;
const TILE = 54;
const TOUCH = 44;

function docked(story: IncidentStory, room: Room): Plan {
  const { width, height, measure, scale, layout } = room;
  const { sources, tracks } = story;
  const count = Math.max(1, tracks.length);
  const phone = layout !== "low";
  const window = phone && layout !== "phone";
  const small = !phone || height < 620 || (count > 1 && height < 860);
  const tile = small ? (phone ? TILE : 50) * Math.min(scale, 1.2) : 90;
  const foot = tile + (small && phone ? 18 : phone ? 12 : 8);
  const pad = 12;
  const lit = sources.map((source) => source.lit + SPARK);
  const wanted = Math.min(count, 3);
  const tall = 21 * scale + 60;
  const strip = 27 * scale;

  let monitor: Box;
  let placed: PlacedSource[];
  let head: number;
  let left = 0;
  const trunk: Docked["trunk"] = [];
  const toneOf = ({ source }: PlacedSource) => (source.kind === "alarm" ? "alarm" : "accent");
  if (window) {
    const side = clamp(width * 0.36, 230, 280);
    const step = Math.min(TILE + 6, ((width - side - pad * 3) / WIDE + 8) / sources.length);
    const grid = sources.length > 3 ? slimSources(sources, pad, 8, side) : gridSources(sources, { columns: 1, x: pad, y: 8, width: side, least: step - 8, short: true }, room);
    placed = grid.placed;
    const wide = width - side - pad * 3;
    monitor = { x: side + pad * 2, y: 8, w: wide, h: Math.min(wide / WIDE, height * 0.4) };
    head = Math.max(grid.bottom, monitor.y + monitor.h) + strip;
    placed.forEach((one, index) => {
      const from = midY(one.box);
      trunk.push({ box: { x: pad + 14.8, y: from, w: 2.4, h: (placed[index + 1]?.box.y ?? head) - from }, tone: toneOf(one), lit: lit[index] });
    });
  } else if (phone) {
    const pair = (width - pad * 2 - 8) / 2;
    const many = sources.length > 2 || (sources.length === 2 && sources.every(({ name }) => linesOf(name, pair - 62, 15, 660, measure) <= 2));
    const full = width / WIDE;
    const paired = gridSources(sources, { columns: many ? 2 : 1, x: pad, y: 8, width: many ? pair : width - pad * 2, least: small ? 46 : 54, short: many }, room);
    const slim = sources.length > 2 && height - paired.bottom - strip - foot - wanted * 46 < full * 0.6;
    const columns = many && !slim ? 2 : 1;
    const grid = slim ? slimSources(sources, pad, 8, width - pad * 2) : paired;
    const rest = height - grid.bottom - strip - foot;
    const needed = (wanted * tall <= rest - full * 0.62 ? tall : 46) * wanted;
    const high = clamp(rest - needed, full * 0.36, full);
    monitor = { x: 0, y: 0, w: width, h: high };
    placed = grid.placed.map((one) => ({ ...one, box: { ...one.box, y: one.box.y + high } }));
    const under = grid.bottom + high;
    head = under + strip;
    placed.forEach((one, index) => {
      const last = index === placed.length - 1;
      const joins = columns > 1 ? index < columns || last : true;
      if (!joins) return;
      const from = midY(one.box);
      trunk.push({ box: { x: pad + 14.8, y: from, w: 2.4, h: (last || columns > 1 ? head : one.box.y + one.box.h + 8) - from }, tone: toneOf(one), lit: lit[index] });
    });
  } else {
    left = clamp(width * 0.34, 220, 330);
    const step = Math.min(TILE, (height - 100) / sources.length);
    const grid = sources.length > 2 ? slimSources(sources, pad, 4, left - pad) : gridSources(sources, { columns: 1, x: pad, y: 4, width: left - pad, least: Math.min(46, step - 6), short: true }, room);
    placed = grid.placed;
    const high = Math.min((left - pad) / WIDE, height - grid.bottom - 16);
    monitor = { x: pad, y: grid.bottom + 8 + Math.max(0, height - grid.bottom - 16 - high) / 2, w: left - pad, h: high };
    head = strip;
    const first = Math.min(midY(placed[0].box), strip - 9);
    placed.forEach((one, index) => {
      const middle = index === 0 ? first : midY(one.box);
      trunk.push({ box: { x: left, y: middle - 1.2, w: 11, h: 2.4 }, tone: toneOf(one), lit: lit[index] });
      if (index > 0) trunk.push({ box: { x: left + 9, y: first, w: 2.4, h: middle - first }, tone: toneOf(one), lit: lit[index] });
    });
    trunk.push({ box: { x: left + 9, y: first - 1.2, w: 19, h: 2.4 }, tone: toneOf(placed[0]), lit: lit[0] }, { box: { x: left + 26.8, y: first, w: 2.4, h: strip - first }, tone: toneOf(placed[0]), lit: lit[0] });
    left += pad;
  }

  const view = { x: left, y: head, w: width - left, h: Math.max(40, height - foot - head) };
  const each = view.h / count;
  const roomy = view.h / wanted >= tall;
  const most = count === 1 ? view.h : roomy ? COMFORTABLE : TILE;
  const seen = each >= (roomy ? tall : 40) ? count : clamp(Math.floor(view.h / (roomy ? tall : 44)), 1, count);
  const row = seen === count ? Math.min(view.h / count, count === 1 ? view.h : Math.max(most, 150)) : view.h / seen;
  const line = pad + 16;
  const x = line + 30;
  const told = tracks.map(({ name }) => name);
  const names = roomy ? 0 : clamp(Math.min(longest(told, measure, 14, 620), Math.max(longest(words(told), measure, 14, 620), view.w * 0.25)) + 14, 58, view.w * 0.3);
  const { lanes, clocks, bottom } = layLanes(story, room, { slot: row, tall: roomy, most: count === 1 ? 320 : 128, top: 0, bottom: row * count, x, r: small ? 13 : 15, start: x + 23, names, end: view.w - 44, clocks: 0 });
  const long = Math.max(view.h, bottom);

  const owl = small ? 69 : 92;
  const owlRoom = small ? 88 : 104;
  const base = height - foot;
  const inner = view.w - pad * 2 - owlRoom - 8;
  const said = story.answer?.verdict === "dismissed" ? "All fine" : story.answer ? "Real concern" : "None yet";
  const answerWide = story.report ? Math.max(Math.min(inner * 0.46, inner - measure("Medium threat", 15, 680) - 26), measure(said, 15, 680) + 26) : inner;
  const reportX = left + pad + answerWide + 8;
  const reportWide = inner - answerWide;
  const ai = { x: width - owlRoom / 2 - owl / 2, y: base + (small ? 3 : 2), w: owl, h: (owl * 2) / 3 };
  const near = view.w - 17;
  const far = view.w - 30;
  return {
    shape: "docked",
    width: view.w,
    height: long,
    monitor,
    sources: placed,
    hub: null,
    lanes,
    clocks: clocks.map((clock) => ({ ...clock, x: clock.x + left, y: head })),
    ai,
    looks: { x: width - owlRoom, y: base + (small ? 49 : 62), w: owlRoom, h: Math.max(0, foot - (small ? 49 : 62)), side: "under" },
    report: story.report ? { x: reportX, y: base + 4, w: reportWide, h: tile } : null,
    answer: { x: left + pad, y: base + 4, w: answerWide, h: tile },
    docked: {
      view,
      rows: { height: row, count: tracks.length, seen },
      tight: small,
      trunk,
      wire: story.report ? { x: reportX + reportWide, y: ai.y + ai.h / 2, w: Math.max(6, ai.x - reportX - reportWide + 4), h: 1.6 } : null,
    },
    paths: wire(story, lanes, {
      into: (lane) => elbows([[line, 0], [line, lane.camera.y], [x - lane.camera.r, lane.camera.y]], 13),
      toAi: (lane) => [[lane.to, lane.wire], [near, lane.wire], [near, long + 4]],
      toReport: (lane) => [[lane.to, lane.wire + 4], [far, lane.wire + 4], [far, long - 7], [reportX - left + reportWide / 2, long - 7], [reportX - left + reportWide / 2, long + 4]],
      between: elbows([[near, long + 8], [near, long + 9]]),
      toAnswer: elbows([[line - 9, 0], [line - 9, long + 4]]),
    }),
  };
}

export function arrangeIncident(story: IncidentStory, room: Room): Plan {
  const { width, height, layout } = room;
  const count = story.tracks.length;
  if (layout === "phone" || layout === "low" || (width < 800 && count * 84 > height * 0.55)) return docked(story, room);
  const lone = (story.moments.length > 0 || !story.known) && story.tracks.filter(({ shots }) => shots.length > 0).length <= 1 && count <= 2 && story.sources.length <= 2;
  let shape: Layout = layout === "desk" && width < 1180 ? "side" : layout;
  if (((shape === "top" && count > 7 && width >= 740) || (shape === "table" && count > 4)) && height < 860) shape = "side";
  else if (shape === "side" && (width < 740 || lone)) shape = "top";
  if (shape === "top" && width >= 800 && height - ((width - 32) * 9) / 16 - 170 >= Math.max(290, count * 92)) return upright(story, room);
  if (shape === "top" || shape === "table") return above(story, room, layout === "desk" && width >= 1360);
  if (shape === "desk" && lone) return above(story, room, width >= 1360);
  return columns(story, room, shape === "desk" && width >= 1360);
}
