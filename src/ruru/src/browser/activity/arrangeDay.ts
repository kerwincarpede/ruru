import type { DayNode, DayStory } from "./day";
import type { Link } from "./model";
import { across, curve, elbows, type Path, type Point } from "./paths";
import { midX, midY, rowsIn, WIDE, type Box, type Room, type Rows } from "./room";
import { clamp } from "./time";

export interface PlacedNode {
  node: DayNode;
  box: Box;
  bare: Box;
  picture: boolean;
}

export interface Head {
  x: number;
  y: number;
  text: string;
}

export interface Column {
  view: Box;
  rows: Rows;
  abreast: number;
  nodes: PlacedNode[];
}

export interface DayPlan {
  width: number;
  height: number;
  heads: Head[];
  nodes: PlacedNode[];
  sources: Column;
  cameras: Column;
  frame: Box | null;
  ai: Box;
  card: Box & { look: "picture" | "row" | "stack" | "tall" };
  ways: Ways;
}

type Place = (index: number, count: number) => Box;

interface Ways {
  seen: (from: Box, to: Box) => Path;
  looked: (from: Box) => Path;
  judged: (to: Box) => Path;
  skipped: (from: Box, to: Box) => Path;
  answered: (from: Box, to: Box) => Path;
}

const NAME = 44;
const LEAST = 44;
const CLOSE = 50;
const EDGE = 4;
const THUMB = 6;
const CAPTION = 76;
const HEAD = 20;
const GROUP = "cameras";

const left = ({ x, y, h }: Box): Point => [x, y + h / 2];
const right = ({ x, y, w, h }: Box): Point => [x + w, y + h / 2];

export interface DayPaths {
  paths: ReadonlyMap<string, Path>;
  faint: ReadonlySet<string>;
}

export type Scrolled = Record<"sources" | "cameras", number>;

export function inView({ view, nodes }: Column, scrolled: number): { node: DayNode; box: Box; there: boolean }[] {
  return nodes.map(({ node, box }) => {
    const middle = view.y + midY(box) - scrolled;
    return { node, box: { ...box, x: view.x + box.x, y: clamp(middle, view.y, view.y + view.h) - box.h / 2 }, there: middle >= view.y && middle <= view.y + view.h };
  });
}

const inGroup = (key: string) => (key.startsWith("camera:") ? GROUP : key);

function gather(links: Link[]): Link[] {
  const groups = new Map<string, Link[]>();
  for (const link of links) {
    const key = `${inGroup(link.from)}>${inGroup(link.to)}`;
    groups.set(key, [...(groups.get(key) ?? []), link]);
  }
  return [...groups].map(([key, all]) => {
    const [link] = all;
    if (key === link.key) return link;
    const first = new Map<number, number>();
    for (const { incidents, lit } of all) incidents.forEach((incident, index) => first.set(incident, Math.min(lit[index], first.get(incident) ?? Infinity)));
    const lit = [...first.values()];
    const pulses = [...new Map(all.flatMap((one) => one.pulses).filter(({ at }) => lit.includes(at)).map((pulse) => [pulse.at, pulse])).values()];
    return { ...link, key, from: inGroup(link.from), to: inGroup(link.to), dashed: all.every(({ dashed }) => dashed), lit, pulses, incidents: [...first.keys()] };
  });
}

export const linksOf = ({ links }: DayStory, { frame }: DayPlan) => (frame ? gather(links) : links);

export function dayPaths(story: DayStory, plan: DayPlan, scrolled: Scrolled): DayPaths {
  const { nodes, sources, cameras, frame, ways } = plan;
  const boxes = new Map(nodes.map(({ node, box }) => [node.key, box]));
  const hidden = new Set<string>();
  for (const { node, box, there } of [...inView(sources, scrolled.sources), ...inView(cameras, scrolled.cameras)]) {
    if (!there) hidden.add(node.key);
    boxes.set(node.key, box);
  }
  if (frame) boxes.set(GROUP, frame);
  const paths = new Map<string, Path>();
  const faint = new Set<string>();
  for (const { key, from, to } of linksOf(story, plan)) {
    const [a, b] = [boxes.get(from), boxes.get(to)];
    if (hidden.has(from) || hidden.has(to)) faint.add(key);
    if (to === "ai" && a) paths.set(key, ways.looked(a));
    else if (from === "ai" && b) paths.set(key, ways.judged(b));
    else if (a && b) {
      if (from.startsWith("threat:")) paths.set(key, ways.answered(a, b));
      else if (to === GROUP) paths.set(key, ways.seen(a, { ...b, y: clamp(midY(a), b.y + 16, b.y + b.h - 16), h: 0 }));
      else paths.set(key, to.startsWith("camera:") ? ways.seen(a, b) : ways.skipped(a, b));
    }
  }
  return { paths, faint };
}

interface Rules {
  tall: number;
  gap: number;
  plain?: number;
  picture?: boolean;
  grouped?: boolean;
}

function column(nodes: DayNode[], view: Box, { tall, gap, plain = tall, picture = false, grouped = false }: Rules): Column {
  const abreast = grouped ? 2 : 1;
  const count = Math.max(1, Math.ceil(nodes.length / abreast));
  const whole = rowsIn(view.h, count, tall + 4, LEAST);
  const loose = whole.seen === count;
  const step = loose ? Math.min(tall + gap, view.h / count) : whole.height;
  const h = Math.min(tall, step - 4);
  const start = loose ? (view.h - step * count) / 2 + (step - h) / 2 : (step - h) / 2;
  const inset = grouped ? EDGE : 0;
  const w = (view.w - (loose ? 0 : THUMB) - inset * (abreast + 1)) / abreast;
  return {
    view,
    rows: { height: step, count, seen: whole.seen },
    abreast,
    nodes: nodes.map((node, index) => {
      const box = { x: inset + (index % abreast) * (w + inset), y: start + Math.floor(index / abreast) * step, w, h };
      const low = Math.min(plain, h);
      const bare = { ...box, y: midY(box) - low / 2, h: low };
      const pictured = picture && node.faces.length > 0;
      return { node, picture: pictured, box: pictured ? box : bare, bare };
    }),
  };
}

function framed(column: Column): Box {
  const { view, rows } = column;
  const h = Math.min(view.h, rows.height * rows.count + 2);
  return { ...view, y: view.y + (view.h - h) / 2, h };
}

const crowded = (count: number, space: number) => count > 3 && space / count < CLOSE;

const startOf = ({ view, nodes: [first] }: Column): Box | undefined => first && { x: view.x, y: view.y + Math.max(0, first.box.y), w: view.w, h: 0 };

function headed(groups: [string, Box | undefined, number][]): Head[] {
  return groups.flatMap(([text, box, above]) => (box && box.y - HEAD >= above ? [{ x: midX(box), y: box.y - HEAD, text }] : []));
}

const rowsOf = (space: number, rows: number) => Math.min(rows, Math.floor(space / LEAST));
const spared = (space: number, rows: number) => rowsOf(space - HEAD, rows) === rowsOf(space, rows);

const startedBy = ({ joined }: DayStory) => (joined ? "Started or joined by" : "Started by");

function put(nodes: DayNode[], place: Place): PlacedNode[] {
  return nodes.map((node, index) => {
    const box = place(index, nodes.length);
    return { node, picture: false, box, bare: box };
  });
}

function stacked(x: number, w: number, top: number, room: number, share: number, tall: number, gap: number): Place {
  return (index, count) => {
    const h = Math.min(tall, room / count - 4);
    const between = count > 1 ? Math.min(gap, (room - h * count) / (count - 1)) : 0;
    const all = h * count + between * (count - 1);
    const start = clamp(top + room * share - all / 2, top, top + room - all);
    return { x, y: start + index * (h + between), w, h };
  };
}

function wide(story: DayStory, room: Room): DayPlan {
  const { sources, cameras, threats, answers } = story;
  const { width, height, scale } = room;
  const pad = width < 1200 ? 20 : 36;
  const top = 40;
  const space = height - top - 26;
  const big = width >= 1600;
  const single = cameras.length === 1;
  const fits = (space / Math.max(1, cameras.length) - 16 - NAME * scale) * WIDE;
  const usual = clamp(width * (single ? 0.13 : big ? 0.165 : 0.145), 146, 380);
  const cameraWide = cameras.length > 1 && fits >= 170 ? Math.min(usual, fits) : usual;
  const picture = cameraWide / WIDE + NAME * scale;
  const pictured = cameras.length > 1 && space / cameras.length - 14 >= picture;
  const roomy = (pictured || single) && Math.max(sources.length, threats.length, answers.length) <= 5;
  const node = (roomy ? (big ? 72 : 60) : 54) * scale;
  const sourceWide = clamp(width * 0.17, 150, 340);
  const cameraX = width * (single ? 0.27 : 0.3) - (big ? 24 : 8);
  const aiX = width * (big ? 0.57 : 0.558);
  const aiWide = clamp(width * (roomy ? 0.125 : 0.11), 104, 300);
  const endWide = clamp(width * (single ? 0.115 : 0.13), 132, 260);
  const threatX = width * (single ? 0.715 : big ? 0.69 : 0.676);
  const answerX = width - pad - endWide;
  const aiY = top + space * (roomy ? 0.3 : 0.27);
  const cardWide = Math.min(single ? 760 : roomy ? 560 : clamp(width * 0.17, 300, 460), threatX - (cameraX + cameraWide) - (single ? 104 : roomy ? 90 : 54), space * (single ? 0.5 : 0.44) * WIDE);
  const cardX = (cameraX + cameraWide + threatX) / 2;
  const cardY = top + space * (roomy ? 0.74 : 0.7);
  const floor = height - 22;
  return {
    width,
    height,
    heads: [
      { x: pad + sourceWide / 2, y: 6, text: startedBy(story) },
      { x: cameraX + cameraWide / 2, y: 6, text: "Cameras" },
      { x: aiX, y: 6, text: "AI" },
      { x: threatX + endWide / 2, y: 6, text: "Threat" },
      { x: answerX + endWide / 2, y: 6, text: "Answer" },
    ],
    nodes: [
      ...put(threats, stacked(threatX, endWide, top, space, roomy ? 0.46 : 0.42, node, 34)),
      ...put(answers, stacked(answerX, endWide, top, space, roomy ? 0.54 : 0.56, node, 34)),
    ],
    sources: column(sources, { x: pad, y: top, w: sourceWide, h: space }, { tall: node, gap: roomy ? 28 : 18 }),
    cameras: column(cameras, { x: cameraX, y: top, w: cameraWide, h: space }, { tall: pictured ? picture : 54 * scale, gap: pictured ? 36 : 46, plain: 54 * scale, picture: pictured }),
    frame: null,
    ai: { x: aiX - aiWide / 2, y: aiY - aiWide / 3, w: aiWide, h: (aiWide * 2) / 3 },
    card: { x: cardX - cardWide / 2, y: cardY - cardWide / WIDE / 2, w: cardWide, h: cardWide / WIDE, look: "picture" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) => {
        const [x, y] = right(a);
        return curve([x, y], [x + (aiX - x) * 0.45, y], [aiX - aiWide, aiY], [aiX - aiWide * 0.5, aiY]);
      },
      judged: (b) => {
        const [x, y] = left(b);
        const from = aiX + aiWide * 0.5;
        return curve([from, aiY], [from + (x - from) * 0.6, aiY], [x - 50, y], [x, y]);
      },
      skipped: (a, b) => {
        const [x, y] = right(a);
        const [end, last] = left(b);
        return elbows([[x, y], [x + 34, y], [x + 34, floor], [end - 34, floor], [end - 34, last], [end, last]], 30);
      },
      answered: (a, b) => across(right(a), left(b)),
    },
  };
}

function open(story: DayStory, room: Room): DayPlan {
  const { sources, cameras, threats, answers } = story;
  const { width, height, scale } = room;
  const pad = 16;
  const lane = 12;
  const grouped = crowded(cameras.length, height - (height < 560 ? 84 : 108) - 34);
  const rows = Math.max(sources.length, grouped ? Math.ceil(cameras.length / 2) : cameras.length);
  const ends = threats.length + answers.length;
  const single = cameras.length === 1;
  const spare = height - 36 - rows * 48;
  const quiet = height - 60 - Math.max(rows * 84, 84 + ends * 62 + 60);
  const card = single && quiet > 150 ? Math.min(quiet, (width * 0.62) / WIDE + 20) : height > 800 ? 124 : clamp(spare, 72, 108);
  const top = card + 32;
  const space = height - top - 8;
  const gap = clamp(width * (grouped ? 0.055 : 0.085), grouped ? 40 : 58, 80);
  const cells = (width - pad * 2 - lane - gap * 2) * (grouped ? 0.29 : 1 / 3);
  const second = pad + cells + gap;
  const third = width - pad - lane - cells;
  const cameraWide = third - gap - second;
  const large = space > 600 || (single && space > 330);
  const picture = cells / WIDE + NAME * scale;
  const pictured = !grouped && cameras.length > 1 && space / cameras.length - 10 >= picture;
  const roomy = large && ends <= 5;
  const owl = clamp(space * (roomy ? 0.2 : 0.17), 62, roomy ? 136 : 110);
  const told = (space - owl - 74) / ends >= LEAST + 7;
  const under = told ? 48 : 22;
  const between = told ? 28 : 20;
  const rest = (space - owl - under - between - 2) / ends;
  const h = Math.min(large ? 64 : 52, rest - 7);
  const step = h + (large ? clamp(rest - h - 40, 14, 40) : 7);
  const block = owl + under + ends * step + between;
  const aiY = top + Math.max(0, space - block) / 2 + owl / 2;
  const threatY = aiY + owl / 2 + under;
  const answerY = threatY + threats.length * step + between - (step - h);
  const ai = { x: third + cells / 2 - owl * 0.75, y: aiY - owl / 2, w: owl * 1.5, h: owl };
  const before = third - 15;
  const after = third + cells + 14;
  const aiX = midX(ai);
  const plain = large ? 64 : 54;
  const turn = threatY - (told ? 32 : 14);
  const started = column(sources, { x: pad, y: top, w: cells, h: space }, { tall: plain, gap: large ? 40 : 14 });
  const shown = column(cameras, { x: second, y: top, w: cameraWide, h: space }, { tall: pictured ? picture : plain, gap: grouped ? 8 : large ? 40 : 14, plain, picture: pictured, grouped });
  const frame = grouped ? framed(shown) : null;
  return {
    width,
    height,
    heads: headed([
      [startedBy(story), startOf(started), card + 8],
      ["Cameras", frame ?? startOf(shown), card + 8],
      ["AI", ai, card + 8],
      ["Threat", { ...ai, y: threatY }, turn + 6],
      ["Answer", { ...ai, y: answerY }, answerY - between + 4],
    ]),
    nodes: [
      ...put(threats, (index) => ({ x: third, y: threatY + index * step, w: cells, h })),
      ...put(answers, (index) => ({ x: third, y: answerY + index * step, w: cells, h })),
    ],
    sources: started,
    cameras: shown,
    frame,
    ai,
    card: { x: pad, y: 8, w: width - pad * 2, h: card, look: "row" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) => {
        const [x, y] = right(a);
        return curve([x, y], [x + gap * 0.75, y], [third - gap * 0.35, aiY], [aiX - ai.w * 0.5, aiY]);
      },
      judged: (b) => elbows([[aiX, aiY + owl / 2 - 4], [aiX, turn], [before, turn], [before, left(b)[1]], left(b)], 11),
      skipped: (a, b) => across(right(a), left(b), 0.6),
      answered: (a, b) => elbows([right(a), [after, right(a)[1]], [after, right(b)[1]], right(b)], 11),
    },
  };
}

function narrow(story: DayStory, room: Room): DayPlan {
  const { sources, cameras, threats, answers } = story;
  const { width, height } = room;
  const scale = Math.min(room.scale, 1.2);
  const pad = 12;
  const short = height < 600;
  const ends = Math.max(threats.length, answers.length, 2);
  const row = (short ? 44 : 50) * scale;
  const endsHigh = Math.min(ends * (row + 7), height * 0.38);
  const base = height - endsHigh - 6;
  const under = short ? 24 : 30;
  const least = short ? 64 : 96;
  const free = base - under - 10;
  const grouped = crowded(cameras.length, free - least);
  const rows = Math.max(sources.length, grouped ? Math.ceil(cameras.length / 2) : cameras.length);
  const spare = free - rows * (short ? 48 : 62);
  const stack = spare >= CAPTION * scale + 130;
  const card = stack ? Math.min(width / WIDE + CAPTION * scale, spare) : least;
  const top = card + (spared(base - under - card - 10, rows) ? HEAD + 6 : 10);
  const space = base - under - top;
  const cells = grouped ? (width - pad * 2) * 0.33 : (width - pad * 2 - 62) / 2;
  const second = pad + cells + (grouped ? 26 : 40);
  const cameraWide = width - (grouped ? 14 : 34) - second;
  const picture = cameraWide / WIDE + NAME * scale;
  const pictured = !grouped && cameras.length > 1 && space / cameras.length - 8 >= picture;
  const plain = 56 * scale;
  const started = column(sources, { x: pad, y: top, w: cells, h: space }, { tall: plain, gap: grouped ? 6 : 20 });
  const shown = column(cameras, { x: second, y: top, w: cameraWide, h: space }, { tall: pictured ? picture : plain, gap: grouped ? 6 : 20, plain, picture: pictured, grouped });
  const frame = grouped ? framed(shown) : null;
  const edge = width - 14;
  const end = (width - pad * 2 - 90 - 22) / 2;
  const aiX = width - 48;
  const aiY = base + endsHigh / 2;
  const judged = put(threats, stacked(pad + 22 + end, end, base, endsHigh, 0.5, row, 7));
  const said = put(answers, stacked(pad, end, base, endsHigh, 0.5, row, 7));
  return {
    width,
    height,
    heads: headed([
      [startedBy(story), startOf(started), card + 2],
      ["Cameras", frame ?? startOf(shown), card + 2],
      ["Threat", judged[0]?.box, base - under + 2],
      ["Answer", said[0]?.box, base - under + 2],
    ]),
    nodes: [...judged, ...said],
    sources: started,
    cameras: shown,
    frame,
    ai: { x: aiX - 38, y: aiY - 26, w: 76, h: 51 },
    card: stack ? { x: 0, y: 0, w: width, h: card, look: "stack" } : { x: pad, y: 2, w: width - pad * 2, h: card, look: "row" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) =>
        grouped
          ? elbows([[aiX + 14, a.y + a.h], [aiX + 14, aiY - 22]])
          : elbows([right(a), [edge, right(a)[1]], [edge, base - 14], [aiX + 14, base - 14], [aiX + 14, aiY - 22]], 14),
      judged: (b) => across([aiX - 35, aiY], right(b)),
      skipped: (a, b) => curve([a.x + 20, a.y + a.h], [a.x + 20, a.y + a.h + 40], [midX(b), b.y - 40], [midX(b), b.y]),
      answered: (a, b) => across(left(a), right(b)),
    },
  };
}

function low(story: DayStory, room: Room): DayPlan {
  const { sources, cameras, threats, answers } = story;
  const { width, height } = room;
  const pad = 12;
  const grouped = crowded(cameras.length, height - 4);
  const rows = Math.max(sources.length, grouped ? Math.ceil(cameras.length / 2) : cameras.length);
  const top = spared(height - 4, rows) ? HEAD + 2 : 2;
  const space = height - top - 2;
  const cardWide = clamp(width * 0.21, 140, 200);
  const gap = clamp(width * 0.03, 16, 32);
  const rest = width - pad * 2 - cardWide - 16 - gap * 3;
  const cells = rest * (grouped ? 0.215 : 0.245);
  const second = pad + cells + gap;
  const cameraWide = rest * (grouped ? 0.365 : 0.245);
  const third = second + cameraWide + gap;
  const threatWide = rest * (grouped ? 0.22 : 0.265);
  const last = third + threatWide + gap;
  const answerWide = rest - cells - cameraWide - threatWide;
  const owl = 48;
  const under = owl + 14;
  const aiX = third + threatWide / 2;
  const before = third - 9;
  const shown = column(cameras, { x: second, y: top, w: cameraWide, h: space }, { tall: 50, gap: grouped ? 4 : 12, grouped });
  const started = column(sources, { x: pad, y: top, w: cells, h: space }, { tall: 50, gap: 12 });
  const frame = grouped ? framed(shown) : null;
  const judged = put(threats, stacked(third, threatWide, under, height - under - 6, 0.5, 50, 10));
  const said = put(answers, stacked(last, answerWide, under, height - under - 6, 0.5, 50, 10));
  return {
    width,
    height,
    heads: headed([
      [startedBy(story), startOf(started), 0],
      ["Cameras", frame ?? startOf(shown), 0],
      ["Threat", judged[0]?.box, owl + 9],
      ["Answer", said[0]?.box, 0],
    ]),
    nodes: [...judged, ...said],
    sources: started,
    cameras: shown,
    frame,
    ai: { x: aiX - owl * 0.75, y: 2, w: owl * 1.5, h: owl },
    card: { x: width - pad - cardWide, y: 4, w: cardWide, h: height - 10, look: "tall" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) => {
        const [x, y] = right(a);
        const owlY = 2 + owl / 2;
        return curve([x, y], [x + gap * 0.9, y], [x + gap * 0.1, owlY], [aiX - owl * 0.72, owlY]);
      },
      judged: (b) => elbows([[aiX, owl], [aiX, owl + 7], [before, owl + 7], [before, left(b)[1]], left(b)], 6),
      skipped: (a, b) => across(right(a), left(b), 0.6),
      answered: (a, b) => across(right(a), left(b)),
    },
  };
}

export function arrangeDay(story: DayStory, room: Room): DayPlan {
  if (room.layout === "phone") return narrow(story, room);
  if (room.layout === "low") return low(story, room);
  return room.layout === "desk" && room.width >= 1100 ? wide(story, room) : open(story, room);
}
