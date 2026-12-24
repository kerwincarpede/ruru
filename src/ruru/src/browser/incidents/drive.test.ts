import { describe, expect, it } from "vitest";
import { createDrive, spring, stretched } from "./drive";
import { layOut, mostOffset, type Row } from "./timeline";

const now = 1_700_000_000;
const rows: Row[] = Array.from({ length: 20 }, (_, index) => ({ id: `${index}`, started: now - index * 9000, ended: now - index * 9000 + 60, times: Array.from({ length: 6 }, (_, n) => now - index * 9000 + n * 10), alarm: false, live: false, turned: null, picture: null }));
const geometry = layOut(rows, rows.map(() => 70), 600, now);
const { points } = geometry;
const last = points[points.length - 1];

function driven(at = 0) {
  const drive = createDrive();
  drive.lay(geometry, points[at]);
  drive.tick(0);
  return drive;
}

function settle(drive: ReturnType<typeof createDrive>, frames = 200) {
  const seen = [];
  for (let n = 0; n < frames; n += 1) {
    const frame = drive.tick(1 / 60);
    seen.push(frame);
    if (frame.still) break;
  }
  return seen;
}

describe("the spring", () => {
  it("comes to rest without going past", () => {
    let at = { value: 100, speed: 0 };
    let before = 100;
    for (let n = 0; n < 200 && at.value !== 0; n += 1) {
      at = spring(at, 0, 13, 1 / 60);
      expect(at.value).toBeLessThanOrEqual(before);
      expect(at.value).toBeGreaterThanOrEqual(0);
      before = at.value;
    }
    expect(at).toEqual({ value: 0, speed: 0 });
  });
});

describe("the playhead", () => {
  it("stays under the finger all the way, and reaches both ends", () => {
    const drive = driven(0);
    const start = drive.tick(0).head;
    drive.grab(start, false);
    for (let y = start; y <= 600; y += 5) {
      drive.drag(y);
      expect(drive.tick(0).head).toBeCloseTo(y, 0);
    }
    expect(drive.nearest()).toBe(last);
    for (let y = 600; y >= start; y -= 5) {
      drive.drag(y);
      expect(drive.tick(0).head).toBeCloseTo(y, 0);
    }
    expect(drive.nearest()).toBe(points[0]);
  });

  it("comes to the finger where the ruler is pressed", () => {
    const drive = driven(0);
    drive.grab(300, true);
    const heads = settle(drive).map(({ head }) => head);
    expect(heads[heads.length - 1]).toBeCloseTo(300, 0);
    heads.slice(1).forEach((head, index) => expect(head).toBeGreaterThanOrEqual(heads[index] - 0.01));
  });

  it("goes on moving while the finger rests at the edge", () => {
    const drive = driven(0);
    drive.grab(300, true);
    settle(drive);
    drive.drag(590);
    const before = drive.where();
    drive.tick(0.05);
    drive.tick(0.05);
    expect(drive.where()).toBeGreaterThan(before);
  });

  it("goes the way of the finger, also from the very edge", () => {
    const drive = driven(0);
    const { head } = drive.tick(0);
    expect(head).toBeLessThan(40);
    drive.grab(head, false);
    drive.drag(head + 3);
    const before = drive.where();
    for (let n = 0; n < 5; n += 1) drive.tick(1 / 60);
    expect(drive.where()).toBe(before);
    expect(before).toBeCloseTo(points[0].y + 3, 0);
  });

  it("settles softly on a moment, and never jumps", () => {
    const drive = driven(30);
    const from = drive.tick(0);
    drive.grab(from.head, false);
    drive.drag(from.head + 7);
    const held = drive.tick(0);
    const point = drive.release();
    const frames = settle(drive);
    expect(Math.abs(frames[0].head - held.head)).toBeLessThan(5);
    expect(frames[frames.length - 1].y).toBeCloseTo(point?.y ?? 0);
    expect(drive.going()).toBe(false);
    expect(drive.holding()).toBe(false);
  });

  it("goes to a moment at once, or softly", () => {
    const drive = driven(0);
    drive.go(points[40].y, false);
    expect(drive.tick(0)).toMatchObject({ y: points[40].y, still: true });
    drive.go(points[0].y, true);
    expect(drive.tick(1 / 60).y).toBeGreaterThan(points[0].y);
    drive.stop();
    expect(drive.going()).toBe(false);
  });

  it("follows the scrolled page, and never past its end", () => {
    const drive = driven(0);
    drive.scrollTo(points[50].s);
    expect(drive.tick(0).y).toBeCloseTo(points[50].y);
    drive.scrollTo(1e6);
    const { y, offset } = drive.tick(0);
    expect(y).toBe(last.y);
    expect(offset).toBeLessThanOrEqual(mostOffset(geometry));
  });

  it("stays where it is on the screen when the list changes, and goes on to where it was going", () => {
    const drive = driven(40);
    const before = drive.tick(0).head;
    const more = layOut([{ ...rows[0], id: "new", started: now + 500, times: [now + 500] }, ...rows], [70, ...rows.map(() => 70)], 600, now);
    drive.lay(more, more.points[41]);
    expect(drive.tick(0).head).toBeCloseTo(before);
    drive.go(more.points[60].y, true);
    drive.tick(1 / 60);
    const at = drive.tick(0);
    drive.lay(more, more.points[60], at.y);
    expect(drive.tick(0).head).toBeCloseTo(at.head);
    expect(drive.going()).toBe(true);
    drive.lay({ ...more, view: 300 }, more.points[60]);
    expect(drive.tick(0)).toMatchObject({ y: more.points[60].y, still: true });
  });

  it("gives a finger the whole way on a timeline that doesn't scroll", () => {
    expect(stretched(50, 0, 100)).toBe(0);
    expect(stretched(50, 100, 0)).toBe(0);
    expect(stretched(100, 100, 5000)).toBeLessThanOrEqual(5000);
    const small = layOut(rows.slice(0, 2), [70, 70], 900, now);
    const drive = createDrive();
    drive.lay(small, small.points[0]);
    drive.grab(small.points[0].y, false);
    drive.drag(small.points[0].y + 60);
    expect(drive.tick(0).y).toBeCloseTo(small.points[0].y + 60);
  });
});
