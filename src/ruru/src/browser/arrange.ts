import type { SavedLayout } from "../app/api";
import { COLUMNS, fromGridItems, gridRows, toGridItems, wallPlacements, type GridItem } from "../wall/layout";

export const MAX_ROWS = 48;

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
