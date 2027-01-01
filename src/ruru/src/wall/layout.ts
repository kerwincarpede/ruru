import type { SavedLayout, TilePlacement } from "../app/api";

export const COLUMNS = 24;
export const MOST_ROWS = 48;
export const ROW_RATIO = 9 / 16;
export const GAP = 4;

export const EMPTY_LAYOUT: SavedLayout = { tiles: [], hidden: [] };

export function defaultPlacements(cameras: string[], columns = COLUMNS): TilePlacement[] {
  if (cameras.length === 0) return [];
  const perRow = Math.min(Math.ceil(Math.sqrt(cameras.length)), columns);
  const size = Math.max(1, Math.floor(columns / perRow));
  return cameras.map((camera, index) => ({
    camera,
    x: (index % perRow) * size,
    y: Math.floor(index / perRow) * size,
    w: size,
    h: size,
  }));
}

export function wallPlacements(cameras: string[], saved: SavedLayout | undefined, columns = COLUMNS): TilePlacement[] {
  const layout = saved ?? EMPTY_LAYOUT;
  const hidden = new Set(layout.hidden);
  const visible = cameras.filter((camera) => !hidden.has(camera));
  if (layout.tiles.length === 0) return defaultPlacements(visible, columns);

  const known = new Map(layout.tiles.map((tile) => [tile.camera, tile]));
  const size = defaultPlacements(visible, columns)[0]?.w ?? columns;
  let bottom = layout.tiles.reduce((max, tile) => Math.max(max, tile.y + tile.h), 0);
  let x = 0;
  return visible.map((camera) => {
    const tile = known.get(camera);
    if (tile) return { ...tile, w: Math.min(tile.w, columns), x: Math.min(tile.x, columns - Math.min(tile.w, columns)) };
    if (x + size > columns) {
      x = 0;
      bottom += size;
    }
    const placed = { camera, x, y: bottom, w: size, h: size };
    x += size;
    return placed;
  });
}

export interface GridItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function toGridItems(placements: TilePlacement[]): GridItem[] {
  return placements.map(({ camera, x, y, w, h }) => ({ i: camera, x, y, w, h }));
}

export function fromGridItems(items: GridItem[], hidden: string[], saved?: SavedLayout): SavedLayout {
  return {
    tiles: items.map(({ i, x, y, w, h }) => ({ camera: i, x, y, w, h, stream: saved?.tiles.find((tile) => tile.camera === i)?.stream })),
    hidden: [...hidden],
  };
}

export function hideCamera(layout: SavedLayout, camera: string): SavedLayout {
  return {
    tiles: layout.tiles.filter((tile) => tile.camera !== camera),
    hidden: layout.hidden.includes(camera) ? layout.hidden : [...layout.hidden, camera],
  };
}

export function showCamera(layout: SavedLayout, camera: string): SavedLayout {
  return { tiles: layout.tiles, hidden: layout.hidden.filter((name) => name !== camera) };
}

export function rowHeight(width: number, columns = COLUMNS): number {
  return Math.max(4, ((width - GAP * (columns + 1)) / columns) * ROW_RATIO);
}

export function gridRows(items: { y: number; h: number }[]): number {
  return items.reduce((rows, item) => Math.max(rows, item.y + item.h), 0);
}

export function compactItems(items: GridItem[]): GridItem[] {
  const placed: GridItem[] = [];
  const hits = (item: GridItem, y: number) =>
    placed.find((other) => item.x < other.x + other.w && other.x < item.x + item.w && y < other.y + other.h && other.y < y + item.h);
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let y = Math.min(item.y, gridRows(placed));
    while (y > 0 && !hits(item, y - 1)) y--;
    for (let other = hits(item, y); other; other = hits(item, y)) y = other.y + other.h;
    placed.push(y === item.y ? item : { ...item, y });
  }
  const place = new Map(placed.map((item) => [item.i, item]));
  return items.map((item) => place.get(item.i) ?? item);
}

export function gridHeight(width: number, rows: number, columns = COLUMNS): number {
  if (rows <= 0) return 0;
  return rows * rowHeight(width, columns) + (rows - 1) * GAP * ROW_RATIO + 2 * GAP;
}

export function fitWidth(width: number, height: number, rows: number, columns = COLUMNS): number {
  if (rows <= 0 || height <= 0 || gridHeight(width, rows, columns) <= height) return width;
  const row = (height - 2 * GAP - (rows - 1) * GAP * ROW_RATIO) / rows;
  const fitted = (row / ROW_RATIO) * columns + GAP * (columns + 1);
  return Math.max(Math.min(width, fitted), Math.min(width, GAP * (columns + 1) + columns * 4));
}
