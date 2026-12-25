const OPEN = "ruru.details";
const WIDTH = "ruru.details.width";
const SKIP = "ruru.skip-quiet";

export const LEAST = 320;
export const MOST = 1200;

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {}
}

export const keptOpen = () => read(OPEN) === "open";

export const keepOpen = (open: boolean) => write(OPEN, open ? "open" : null);

export const keptSkip = () => read(SKIP) === "on";

export const keepSkip = (on: boolean) => write(SKIP, on ? "on" : null);

export function keptWidth(): number | null {
  const width = Number(read(WIDTH) ?? NaN);
  return width >= LEAST && width <= MOST ? width : null;
}

export const keepWidth = (width: number | null) => write(WIDTH, width === null ? null : String(width));

export function fitWidth(width: number, room: number): number {
  return Math.round(Math.max(LEAST, Math.min(width, room, MOST)));
}
