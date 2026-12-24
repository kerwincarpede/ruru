import type { SavedLayout } from "../../app/api";
import { COLUMNS, defaultPlacements, fromGridItems, GAP, gridRows, ROW_RATIO, rowHeight, toGridItems, wallPlacements, type GridItem } from "../../wall/layout";

export const MAX_ROWS = 48;
const MAGNET = 1.5;

export type Direction = "left" | "right" | "up" | "down";

const overlap = (a: GridItem, b: GridItem) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function settle(items: GridItem[], first?: string): GridItem[] {
  const order = [...items].sort((a, b) => a.y - b.y || Number(b.i === first) - Number(a.i === first) || a.x - b.x);
  const placed = new Map<string, GridItem>();
  for (const item of order) {
    const others = [...placed.values()];
    const hit = (y: number) => others.find((other) => overlap({ ...item, y }, other));
    let y = Math.min(item.y, gridRows(others));
    while (y > 0 && !hit(y)) y -= 1;
    for (let other = hit(y); other; other = hit(y)) y = other.y + other.h;
    placed.set(item.i, { ...item, y });
  }
  return items.map((item) => placed.get(item.i) as GridItem);
}

const change = (items: GridItem[], camera: string, next: Partial<GridItem>) =>
  settle(
    items.map((item) => (item.i === camera ? { ...item, ...next } : item)),
    camera,
  );

export interface Point {
  x: number;
  y: number;
}

export type Spot = Omit<GridItem, "i">;

export interface Plan {
  next: GridItem[];
  onto?: string;
  spot?: Spot;
}

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));

export const step = (width: number, taller = 1): Point => ({ x: (width - GAP) / COLUMNS, y: (rowHeight(width) + GAP * ROW_RATIO) * taller });

export const boardHeight = (width: number, rows: number, taller = 1) => rows * step(width, taller).y - GAP * ROW_RATIO + 2 * GAP;

const MOST_TALLER = 2;

export function tallerFor(items: GridItem[], width: number, least: number, fill: boolean): number {
  const lowest = Math.min(COLUMNS, ...items.map(({ h }) => h));
  const reachable = (least + GAP * ROW_RATIO) / (lowest * step(width).y);
  const filling = fill ? Math.min(COLUMNS / Math.max(1, gridRows(items)), 4 / 3) : 1;
  return clamp(Math.max(reachable, filling), 1, MOST_TALLER);
}

export function boxOf({ x, y, w, h }: Spot, width: number, taller = 1) {
  const one = step(width, taller);
  return { left: GAP + x * one.x, top: GAP + y * one.y, width: w * one.x - GAP, height: h * one.y - GAP * ROW_RATIO };
}

const holds = (item: GridItem, { x, y }: Point) => x >= item.x && x < item.x + item.w && y >= item.y && y < item.y + item.h;

export function swap(items: GridItem[], one: string, other: string): GridItem[] {
  const place = (camera: string) => items.find((item) => item.i === camera) as GridItem;
  return items.map((item) => (item.i === one ? { ...place(other), i: one } : item.i === other ? { ...place(one), i: other } : item));
}

export const samePlaces = (a: GridItem[], b: GridItem[]) => a.every((item, index) => (["x", "y", "w", "h"] as const).every((side) => item[side] === b[index][side]));

export function carried(items: GridItem[], camera: string, pointer: Point, corner: Point): Plan | null {
  const tile = items.find((item) => item.i === camera);
  if (!tile || pointer.x < 0 || pointer.x >= COLUMNS || pointer.y < 0) return null;
  const onto = items.find((item) => item !== tile && holds(item, pointer))?.i;
  if (onto !== undefined) return { next: swap(items, camera, onto), onto };

  const free = (x: number, y: number) => !items.some((item) => item !== tile && overlap({ ...tile, x, y }, item));
  const rows = gridRows(items);
  const at = { x: Math.floor(pointer.x), y: Math.floor(pointer.y) };
  const below = at.y >= rows;
  const edges = new Set([0, COLUMNS, ...items.filter((item) => item !== tile).flatMap((item) => [item.x, item.x + item.w])]);
  let best: Point | null = null;
  let nearest = Infinity;
  for (let y = below ? rows : Math.max(0, at.y - tile.h + 1); y <= (below ? rows : at.y); y += 1) {
    for (let x = below ? 0 : Math.max(0, at.x - tile.w + 1); x <= Math.min(below ? COLUMNS : at.x, COLUMNS - tile.w); x += 1) {
      const far = Math.hypot(x - corner.x, below ? 0 : y - corner.y) - (edges.has(x) || edges.has(x + tile.w) ? MAGNET : 0);
      if (far >= nearest || !free(x, y)) continue;
      nearest = far;
      best = { x, y };
    }
  }
  if (!best) return null;
  while (best.y > 0 && free(best.x, best.y - 1)) best.y -= 1;
  const next = change(items, camera, best);
  return samePlaces(next, items) ? null : { next, spot: { ...best, w: tile.w, h: tile.h } };
}

export function stretched(items: GridItem[], camera: string, by: Point, lock: boolean): Plan | null {
  const tile = items.find((item) => item.i === camera);
  if (!tile) return null;
  const most = Math.abs(by.x) >= Math.abs(by.y) ? by.x : by.y;
  const w = clamp(Math.round(tile.w + (lock ? most : by.x)), 1, COLUMNS - tile.x);
  const h = lock ? w : clamp(Math.round(tile.h + by.y), 1, MAX_ROWS);
  if (w === tile.w && h === tile.h) return null;
  return { next: change(items, camera, { w, h }), spot: { x: tile.x, y: tile.y, w, h } };
}

const SPANS: Record<number, string> = { 4: "⅙ width", 6: "¼ width", 8: "⅓ width", 12: "½ width", 16: "⅔ width", 18: "¾ width", 24: "Full width" };

export const spanOf = (w: number) => SPANS[w] ?? `${Math.round((w / COLUMNS) * 100)}% width`;

export function placeOf({ x, y, w, h }: Spot, rows: number): string {
  const across = (x + w / 2) / COLUMNS;
  const down = (y + h / 2) / Math.max(1, rows);
  const side = w === COLUMNS ? "" : across < 0.3 ? "left" : across < 0.45 ? "left of centre" : across <= 0.55 ? "centre" : across <= 0.7 ? "right of centre" : "right";
  const level = h >= rows ? "" : down < 0.3 ? "top" : down <= 0.7 ? "middle" : "bottom";
  const place = level === "middle" && side === "centre" ? side : [level, side].filter(Boolean).join(side.includes(" ") ? ", " : " ") || "whole wall";
  return place[0].toUpperCase() + place.slice(1);
}

export function move(items: GridItem[], camera: string, direction: Direction): GridItem[] {
  const tile = items.find((item) => item.i === camera);
  if (!tile) return items;
  if (direction === "left" || direction === "right") {
    const by = direction === "left" ? -1 : 1;
    const beside = items.find((item) => item.x === tile.x + by * tile.w && item.y === tile.y && item.w === tile.w && item.h === tile.h);
    if (beside) return items.map((item) => (item === tile ? { ...item, x: beside.x } : item === beside ? { ...item, x: tile.x } : item));
    const x = Math.max(0, Math.min(COLUMNS - tile.w, tile.x + by));
    return x === tile.x ? items : change(items, camera, { x });
  }
  const by = direction === "up" ? -1 : 1;
  for (let y = tile.y + by; y >= 0 && y <= gridRows(items); y += by) {
    const next = change(items, camera, { y });
    const now = next.find((item) => item.i === camera) as GridItem;
    if (Math.sign(now.y - tile.y) === by) return next;
  }
  return items;
}

export function resize(items: GridItem[], camera: string, direction: Direction, lock: boolean): GridItem[] {
  const tile = items.find((item) => item.i === camera);
  if (!tile) return items;
  const by = direction === "right" || direction === "down" ? 1 : -1;
  const wider = lock || direction === "left" || direction === "right";
  const w = wider ? Math.max(1, Math.min(COLUMNS - tile.x, tile.w + by)) : tile.w;
  const h = lock ? w : wider ? tile.h : Math.max(1, Math.min(MAX_ROWS, tile.h + by));
  return w === tile.w && h === tile.h ? items : change(items, camera, { w, h });
}

export function scale(items: GridItem[], camera: string, by: number, lock: boolean): GridItem[] {
  const tile = items.find((item) => item.i === camera);
  if (!tile) return items;
  const w = Math.max(1, Math.min(COLUMNS, tile.w + by));
  const h = lock ? w : Math.max(1, Math.min(MAX_ROWS, Math.round((tile.h * w) / tile.w)));
  return w === tile.w && h === tile.h ? items : change(items, camera, { w, h, x: Math.min(tile.x, COLUMNS - w) });
}

export function arranged(cameras: string[], layout: SavedLayout | undefined): SavedLayout {
  const tiles = wallPlacements(cameras, layout);
  return fromGridItems(settle(toGridItems(tiles)), layout?.hidden ?? [], layout);
}

export function sameLayout(a: SavedLayout, b: SavedLayout): boolean {
  const key = ({ tiles, hidden }: SavedLayout) => JSON.stringify([tiles.map(({ camera, x, y, w, h, stream }) => [camera, x, y, w, h, stream]), hidden]);
  return key(a) === key(b);
}

export const inOrder = (items: GridItem[]) => [...items].sort((a, b) => a.y - b.y || a.x - b.x);

function placed(items: GridItem[], places: GridItem[]): GridItem[] {
  const known = new Map(places.map((place) => [place.i, place]));
  return items.map((item) => known.get(item.i) as GridItem);
}

export function equal(items: GridItem[]): GridItem[] {
  return placed(items, toGridItems(defaultPlacements(inOrder(items).map(({ i }) => i))));
}

const LARGE = [
  { big: 18, small: 6 },
  { big: 16, small: 8 },
  { big: 16, small: 4 },
  { big: 12, small: 6 },
  { big: 12, small: 4 },
];

export function oneLarge(items: GridItem[], camera: string): GridItem[] {
  const rest = inOrder(items).filter(({ i }) => i !== camera);
  if (rest.length === 0) return equal(items);
  const plans = LARGE.map(({ big, small }) => {
    const across = COLUMNS / small;
    const beside = (across - big / small) * (big / small);
    const rows = big + Math.ceil(Math.max(0, rest.length - beside) / across) * small;
    return { big, small, across, beside, used: (big * big + rest.length * small * small) / Math.max(COLUMNS, rows) ** 2 };
  });
  const { big, small, across, beside } = plans.reduce((best, plan) => (plan.used > best.used + 0.01 ? plan : best));
  const perRow = across - big / small;
  const others = rest.map(({ i }, index) => {
    const under = index - beside;
    const spot = under < 0 ? { x: big + (index % perRow) * small, y: Math.floor(index / perRow) * small } : { x: (under % across) * small, y: big + Math.floor(under / across) * small };
    return { i, ...spot, w: small, h: small };
  });
  return placed(items, [{ i: camera, x: 0, y: 0, w: big, h: big }, ...others]);
}

export type Shape = { kind: "equal" } | { kind: "large"; camera: string } | { kind: "own" };

export function shapeOf(items: GridItem[]): Shape {
  const same = (some: GridItem[]) => some.every(({ w, h }) => w === some[0].w && h === some[0].h);
  if (same(items)) return { kind: "equal" };
  const [largest, ...others] = [...items].sort((a, b) => b.w * b.h - a.w * a.h);
  return same(others) && largest.w > others[0].w ? { kind: "large", camera: largest.i } : { kind: "own" };
}
