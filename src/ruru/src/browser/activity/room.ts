import type { Layout } from "../layout";
import { clamp } from "./time";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Measure = (text: string, size: number, weight: number) => number;

export interface Room {
  width: number;
  height: number;
  layout: Layout;
  scale: number;
  measure: Measure;
}

export const WIDE = 16 / 9;

export const midX = ({ x, w }: Box) => x + w / 2;
export const midY = ({ y, h }: Box) => y + h / 2;
export const boxed = ({ x, y, w, h }: Box) => ({ left: x, top: y, width: w, height: h });
export const around = (x: number, y: number, r: number): Box => ({ x: x - r, y: y - r, w: r * 2, h: r * 2 });

export function linesOf(text: string, width: number, size: number, weight: number, measure: Measure): number {
  const space = measure(" ", size, weight);
  let lines = 1;
  let used = 0;
  for (const word of text.split(" ")) {
    const long = measure(word, size, weight);
    if (used > 0 && used + space + long > width) {
      lines += 1;
      used = 0;
    }
    lines += Math.max(0, Math.ceil(long / width) - 1);
    used += (used > 0 ? space : 0) + (long % width || long);
  }
  return lines;
}

export interface Rows {
  height: number;
  count: number;
  seen: number;
}

export function rowsIn(room: number, count: number, wanted: number, least: number): Rows {
  const seen = clamp(Math.floor(room / clamp(room / count, least, wanted)), 1, Math.max(1, count));
  return { height: seen < count ? room / seen : Math.min(wanted, room / seen), count, seen };
}
