import type { SavedLayout } from "../app/api";
import { COLUMNS, fromGridItems, gridRows, toGridItems, wallPlacements, type GridItem } from "../wall/layout";

/** The tallest a tile may be. Mirrors `MAX_TILE_SPAN` in src-tauri/src/settings.rs. */
export const MAX_ROWS = 48;

export type Direction = "left" | "right" | "up" | "down";

const overlap = (a: GridItem, b: GridItem) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * `items` pulled up as far as they go without overlapping, which is how the
 * wall draws them. `first` keeps its place over another in the same row.
 */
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

/**
 * `items` with `camera` one step over. It changes places with a neighbour of
 * its own size, and otherwise moves a column, or past what is above or below.
 */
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

/** `items` with `camera` one step larger to the right or down, or smaller to the left or up. `lock` keeps it 16:9. */
export function resize(items: GridItem[], camera: string, direction: Direction, lock: boolean): GridItem[] {
  const tile = items.find((item) => item.i === camera);
  if (!tile) return items;
  const by = direction === "right" || direction === "down" ? 1 : -1;
  const wider = lock || direction === "left" || direction === "right";
  const w = wider ? Math.max(1, Math.min(COLUMNS - tile.x, tile.w + by)) : tile.w;
  const h = lock ? w : wider ? tile.h : Math.max(1, Math.min(MAX_ROWS, tile.h + by));
  return w === tile.w && h === tile.h ? items : change(items, camera, { w, h });
}

/** `layout` as the wall shows it for `cameras`, with a place for each one that is not hidden. */
export function arranged(cameras: string[], layout: SavedLayout | undefined): SavedLayout {
  const tiles = wallPlacements(cameras, layout);
  return fromGridItems(settle(toGridItems(tiles)), layout?.hidden ?? [], layout);
}

/** Whether two layouts put every camera in the same place. */
export function sameLayout(a: SavedLayout, b: SavedLayout): boolean {
  const key = ({ tiles, hidden }: SavedLayout) => JSON.stringify([tiles.map(({ camera, x, y, w, h, stream }) => [camera, x, y, w, h, stream]), hidden]);
  return key(a) === key(b);
}
