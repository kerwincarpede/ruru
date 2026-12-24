import type { DayNode, DayStory } from "./day";
import { across, curve, elbows, type Path, type Point } from "./paths";
import { midX, midY, rowsIn, WIDE, type Box, type Room, type Rows } from "./room";
import { clamp } from "./time";

export interface PlacedNode {
  node: DayNode;
  box: Box;
  picture: boolean;
}

export interface Column {
  view: Box;
  rows: Rows;
  nodes: PlacedNode[];
}

export interface DayPlan {
  width: number;
  height: number;
  heads: { x: number; text: string }[];
  nodes: PlacedNode[];
  sources: Column;
  cameras: Column;
  ai: Box;
  card: Box & { look: "picture" | "row" | "stack" };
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

export function dayPaths({ links }: DayStory, { nodes, sources, cameras, ways }: DayPlan, scrolled: Scrolled): DayPaths {
  const boxes = new Map(nodes.map(({ node, box }) => [node.key, box]));
  const hidden = new Set<string>();
  for (const { node, box, there } of [...inView(sources, scrolled.sources), ...inView(cameras, scrolled.cameras)]) {
    if (!there) hidden.add(node.key);
    boxes.set(node.key, box);
  }
  const paths = new Map<string, Path>();
  const faint = new Set<string>();
  for (const { key, from, to } of links) {
    const [a, b] = [boxes.get(from), boxes.get(to)];
    if (hidden.has(from) || hidden.has(to)) faint.add(key);
    if (to === "ai" && a) paths.set(key, ways.looked(a));
    else if (from === "ai" && b) paths.set(key, ways.judged(b));
    else if (a && b) {
      if (from.startsWith("threat:")) paths.set(key, ways.answered(a, b));
      else paths.set(key, to.startsWith("camera:") ? ways.seen(a, b) : ways.skipped(a, b));
    }
  }
  return { paths, faint };
}

function column(nodes: DayNode[], view: Box, tall: number, gap: number, picture = false): Column {
  const count = Math.max(1, nodes.length);
  const whole = rowsIn(view.h, count, tall + 4, LEAST);
  const loose = whole.seen === count;
  const step = loose ? Math.min(tall + gap, view.h / count) : whole.height;
  const h = Math.min(tall, step - 4);
  const start = loose ? (view.h - step * count) / 2 + (step - h) / 2 : (step - h) / 2;
  return {
    view,
    rows: { height: step, count: nodes.length, seen: whole.seen },
    nodes: nodes.map((node, index) => ({ node, picture, box: { x: 0, y: start + index * step, w: view.w, h } })),
  };
}

const put = (nodes: DayNode[], place: Place): PlacedNode[] => nodes.map((node, index) => ({ node, picture: false, box: place(index, nodes.length) }));

function stacked(x: number, w: number, top: number, room: number, share: number, tall: number, gap: number): Place {
  return (index, count) => {
    const h = Math.min(tall, room / count - 4);
    const between = count > 1 ? Math.min(gap, (room - h * count) / (count - 1)) : 0;
    const all = h * count + between * (count - 1);
    const start = clamp(top + room * share - all / 2, top, top + room - all);
    return { x, y: start + index * (h + between), w, h };
  };
}

function wide({ sources, cameras, threats, answers, joined }: DayStory, room: Room): DayPlan {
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
  const cameraX = width * 0.3 - (big ? 24 : 8);
  const aiX = width * (big ? 0.57 : 0.558);
  const aiWide = clamp(width * (roomy ? 0.125 : 0.11), 104, 300);
  const endWide = clamp(width * (single ? 0.115 : 0.13), 132, 260);
  const threatX = width * (single ? 0.7 : big ? 0.69 : 0.676);
  const answerX = width - pad - endWide;
  const aiY = top + space * (roomy ? 0.3 : 0.27);
  const cardWide = Math.min(single ? 760 : roomy ? 560 : 300, threatX - (cameraX + cameraWide) - (single ? 124 : roomy ? 90 : 54), space * (single ? 0.5 : 0.44) * WIDE);
  const cardX = (cameraX + cameraWide + threatX) / 2;
  const cardY = top + space * (roomy ? 0.74 : 0.7);
  const floor = height - 22;
  return {
    width,
    height,
    heads: [
      { x: pad + sourceWide / 2, text: joined ? "Started or joined by" : "Started by" },
      { x: cameraX + cameraWide / 2, text: "Cameras" },
      { x: aiX, text: "AI" },
      { x: threatX + endWide / 2, text: "Threat" },
      { x: answerX + endWide / 2, text: "Answer" },
    ],
    nodes: [
      ...put(threats, stacked(threatX, endWide, top, space, roomy ? 0.46 : 0.42, node, 34)),
      ...put(answers, stacked(answerX, endWide, top, space, roomy ? 0.54 : 0.56, node, 34)),
    ],
    sources: column(sources, { x: pad, y: top, w: sourceWide, h: space }, node, roomy ? 28 : 18),
    cameras: column(cameras, { x: cameraX, y: top, w: cameraWide, h: space }, pictured ? picture : 54 * scale, pictured ? 36 : 46, pictured),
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

function open({ sources, cameras, threats, answers }: DayStory, room: Room): DayPlan {
  const { width, height, scale } = room;
  const pad = 16;
  const rows = Math.max(sources.length, cameras.length);
  const ends = threats.length + answers.length;
  const single = cameras.length === 1;
  const spare = height - 36 - rows * 48;
  const quiet = height - 60 - Math.max(rows * 84, 84 + ends * 62 + 60);
  const card = single && quiet > 150 ? Math.min(quiet, (width * 0.62) / WIDE + 20) : height > 800 ? 124 : clamp(spare, 72, 108);
  const top = card + 22;
  const space = height - top - 12;
  const cells = (width - pad * 2 - clamp(width * 0.17, 116, 160)) / 3;
  const gap = (width - pad * 2 - cells * 3) / 2;
  const second = pad + cells + gap;
  const third = second + cells + gap;
  const large = space > 600 || (single && space > 330);
  const picture = cells / WIDE + NAME * scale;
  const pictured = cameras.length > 1 && space / cameras.length - 10 >= picture;
  const roomy = large && ends <= 5;
  const owl = clamp(space * (roomy ? 0.2 : 0.17), 62, roomy ? 170 : 120);
  const h = Math.min(large ? 64 : 52, (space - owl - 44) / ends - 7);
  const step = h + (large ? clamp((space - owl - 44) / ends - h - 40, 14, 40) : 7);
  const block = owl + 22 + ends * step + 20;
  const aiY = top + Math.max(0, space - block) / 2 + owl / 2;
  const threatY = aiY + owl / 2 + 22;
  const answerY = threatY + threats.length * step + 20;
  const ai = { x: third + cells / 2 - owl * 0.75, y: aiY - owl / 2, w: owl * 1.5, h: owl };
  const before = third - 15;
  const after = third + cells + 11;
  const aiX = midX(ai);
  return {
    width,
    height,
    heads: [],
    nodes: [
      ...put(threats, (index) => ({ x: third, y: threatY + index * step, w: cells, h })),
      ...put(answers, (index) => ({ x: third, y: answerY + index * step, w: cells, h })),
    ],
    sources: column(sources, { x: pad, y: top, w: cells, h: space }, large ? 64 : 54, large ? 40 : 14),
    cameras: column(cameras, { x: second, y: top, w: cells, h: space }, pictured ? picture : large ? 60 : 52, large ? 40 : 14, pictured),
    ai,
    card: { x: pad, y: 8, w: width - pad * 2, h: card, look: "row" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) => {
        const [x, y] = right(a);
        return curve([x, y], [x + gap * 0.75, y], [third - gap * 0.35, aiY], [aiX - ai.w * 0.5, aiY]);
      },
      judged: (b) => elbows([[aiX, aiY + owl / 2 - 4], [aiX, threatY - 11], [before, threatY - 11], [before, left(b)[1]], left(b)], 11),
      skipped: (a, b) => across(right(a), left(b), 0.6),
      answered: (a, b) => elbows([right(a), [after, right(a)[1]], [after, right(b)[1]], right(b)], 11),
    },
  };
}

function narrow({ sources, cameras, threats, answers }: DayStory, room: Room): DayPlan {
  const { width, height } = room;
  const scale = Math.min(room.scale, 1.2);
  const pad = 12;
  const ends = Math.max(threats.length, answers.length, 2);
  const row = (height < 600 ? 44 : 50) * scale;
  const endsHigh = Math.min(ends * (row + 7), height * 0.38);
  const whole = width / WIDE + 76 * scale;
  const stack = cameras.length <= 2 && height - whole - endsHigh - 50 >= Math.max(sources.length, cameras.length) * 62;
  const card = stack ? whole : height < 600 ? 72 : 96;
  const top = card + 14;
  const cells = (width - pad * 2 - 46 - 22) / 2;
  const second = pad + cells + 46;
  const edge = width - 14;
  const base = height - endsHigh - 6;
  const space = base - 30 - top;
  const picture = cells / WIDE + NAME * scale;
  const pictured = !stack && cameras.length > 1 && space / cameras.length - 8 >= picture;
  const end = (width - pad * 2 - 90 - 22) / 2;
  const aiX = width - 48;
  const aiY = base + endsHigh / 2;
  return {
    width,
    height,
    heads: [],
    nodes: [
      ...put(threats, stacked(pad + 22 + end, end, base, endsHigh, 0.5, row, 7)),
      ...put(answers, stacked(pad, end, base, endsHigh, 0.5, row, 7)),
    ],
    sources: column(sources, { x: pad, y: top, w: cells, h: space }, 58 * scale, 22),
    cameras: column(cameras, { x: second, y: top, w: cells, h: space }, pictured ? picture : 54 * scale, 18, pictured),
    ai: { x: aiX - 38, y: aiY - 26, w: 76, h: 51 },
    card: stack ? { x: 0, y: 0, w: width, h: card, look: "stack" } : { x: pad, y: 4, w: width - pad * 2, h: card, look: "row" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) => elbows([right(a), [edge, right(a)[1]], [edge, base - 14], [aiX + 14, base - 14], [aiX + 14, aiY - 22]], 14),
      judged: (b) => across([aiX - 35, aiY], right(b)),
      skipped: (a, b) => curve([a.x + 20, a.y + a.h], [a.x + 20, a.y + a.h + 40], [midX(b), b.y - 40], [midX(b), b.y]),
      answered: (a, b) => across(left(a), right(b)),
    },
  };
}

function low({ sources, cameras, threats, answers }: DayStory, room: Room): DayPlan {
  const { width, height } = room;
  const pad = 12;
  const cells = clamp(width * 0.2, 130, 200);
  const second = pad + cells + 32;
  const third = second + cells + 38;
  const end = clamp(width * 0.155, 116, 160);
  const last = third + end + 24;
  const rest = width - pad - last;
  const owl = 50;
  const under = owl + 14;
  const aiX = third + end / 2;
  const before = third - 12;
  const space = height - 10;
  return {
    width,
    height,
    heads: [],
    nodes: [...put(threats, stacked(third, end, under, height - under - 6, 0, 46, 6)), ...put(answers, stacked(last, rest, under, height - under - 6, 0, 46, 6))],
    sources: column(sources, { x: pad, y: 4, w: cells, h: space }, 50, 8),
    cameras: column(cameras, { x: second, y: 4, w: cells, h: space }, 50, 8),
    ai: { x: aiX - owl * 0.75, y: 2, w: owl * 1.5, h: owl },
    card: { x: last, y: 4, w: rest, h: 54, look: "row" },
    ways: {
      seen: (a, b) => across(right(a), left(b)),
      looked: (a) => across(right(a), [aiX - owl * 0.72, 2 + owl / 2]),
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
