import { clamp } from "./time";

export type Point = [number, number];

export interface Path {
  points: Point[];
  ends: number[];
  length: number;
  hidden: number;
}

const CURVE = 28;
const CORNER = 7;

function measured(all: Point[]): Path {
  const points = all.filter(([x, y], index) => index === 0 || Math.hypot(x - all[index - 1][0], y - all[index - 1][1]) > 0.01);
  if (points.length === 1) points.push([...points[0]]);
  let length = 0;
  const ends = points.map(([x, y], index) => (length += index === 0 ? 0 : Math.hypot(x - points[index - 1][0], y - points[index - 1][1])));
  return { points, ends, length, hidden: 0 };
}

const bend = (parts: number, at: (f: number) => Point): Point[] => Array.from({ length: parts + 1 }, (_, index) => at(index / parts));

export function curve([x1, y1]: Point, [ax, ay]: Point, [bx, by]: Point, [x2, y2]: Point): Path {
  return measured(
    bend(CURVE, (f) => {
      const g = 1 - f;
      const mix = (one: number, two: number, three: number, four: number) => g * g * g * one + 3 * g * g * f * two + 3 * g * f * f * three + f * f * f * four;
      return [mix(x1, ax, bx, x2), mix(y1, ay, by, y2)];
    }),
  );
}

export function across(from: Point, to: Point, pull = 0.5): Path {
  const reach = (to[0] - from[0]) * pull;
  return curve(from, [from[0] + reach, from[1]], [to[0] - reach, to[1]], to);
}

export function elbows(corners: Point[], radius = 12): Path {
  const points: Point[] = [corners[0]];
  for (let index = 1; index < corners.length - 1; index += 1) {
    const [x, y] = corners[index];
    const [px, py] = corners[index - 1];
    const [nx, ny] = corners[index + 1];
    const near = Math.min(radius, Math.hypot(x - px, y - py) / 2);
    const far = Math.min(radius, Math.hypot(nx - x, ny - y) / 2);
    const start: Point = [x - Math.sign(x - px) * near, y - Math.sign(y - py) * near];
    const end: Point = [x + Math.sign(nx - x) * far, y + Math.sign(ny - y) * far];
    points.push(
      ...bend(CORNER, (f): Point => {
        const g = 1 - f;
        return [g * g * start[0] + 2 * g * f * x + f * f * end[0], g * g * start[1] + 2 * g * f * y + f * f * end[1]];
      }),
    );
  }
  points.push(corners[corners.length - 1]);
  return measured(points);
}

export function pointAt({ points, ends, length }: Path, fraction: number): Point {
  const wanted = clamp(fraction, 0, 1) * length;
  let index = 1;
  while (index < ends.length - 1 && ends[index] < wanted) index += 1;
  const span = ends[index] - ends[index - 1] || 1;
  const part = clamp((wanted - ends[index - 1]) / span, 0, 1);
  const [x1, y1] = points[index - 1];
  const [x2, y2] = points[index];
  return [x1 + (x2 - x1) * part, y1 + (y2 - y1) * part];
}
