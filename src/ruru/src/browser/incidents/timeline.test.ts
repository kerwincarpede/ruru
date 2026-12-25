import { describe, expect, it } from "vitest";
import { incidentDetail, incidentItem } from "../../test/incidents";
import { along, carried, layOut, mostOffset, nearestPoint, playLength, pointFor, restAt, roundly, rowOf, shortDay, tooTall, type Row } from "./timeline";

const now = 1_700_000_000;
const row = (id: string, started: number, count = 1, more: Partial<Row> = {}): Row => ({
  id,
  started,
  ended: started + 60,
  times: Array.from({ length: count }, (_, index) => started + index * 10),
  alarm: false,
  live: false,
  turned: null,
  picture: null,
  ...more,
});
const VIEW = 600;
const lay = (rows: Row[], view = VIEW) => layOut(rows, rows.map(() => 70), view, now);

describe("the day at the top", () => {
  it("has a short form that is never cut", () => {
    expect(["20 December", "3 January 2025", "Yesterday", "20 May"].map(shortDay)).toEqual(["20 Dec", "3 Jan 2025", "Yesterday", "20 May"]);
  });
});

describe("the timeline in a drawer", () => {
  const day = 24 * 3600;
  const evening = new Date(2026, 11, 20, 20).getTime() / 1000;
  const rows = [row("a", evening - 100, 30), row("b", evening - 900), row("c", evening - 6 * 3600), row("d", evening - 2 * day)];
  const packed = layOut(rows, rows.map(() => 46), VIEW, evening, true);

  it("gives every incident one height, however many pictures it has", () => {
    expect(packed.boxes.map(({ height }) => height)).toEqual([46, 46, 46, 46]);
    expect(packed.boxes.flatMap(({ ticks }) => ticks)).toEqual([]);
    expect(packed.boxes[0].label).toBe(packed.boxes[0].y + 14);
    expect(packed.points.filter(({ row: index }) => index === 0)).toHaveLength(30);
  });

  it("keeps quiet time short, and says it where it was long", () => {
    expect(packed.gaps.map(({ height }) => height)).toEqual([6, 22, 30]);
    expect(packed.gaps.map(({ text, day: newDay }) => [text, newDay])).toEqual([[null, false], [expect.stringContaining("h quiet"), false], [expect.any(String), true]]);
    expect(packed.height).toBeLessThan(layOut(rows, rows.map(() => 46), VIEW, evening).height);
  });
});

describe("the length of a clip", () => {
  it("is in minutes and seconds", () => {
    expect([0.2, 9, 66, 3599.6, -3].map(playLength)).toEqual(["0:00", "0:09", "1:06", "60:00", "0:00"]);
  });
});

describe("a row", () => {
  it("has a time for every moment, and its start when nothing was taken", () => {
    const pictures = [
      { token: "a", camera: "gate", at: now - 90 },
      { token: "b", camera: "yard", at: now - 90 },
      { token: "c", camera: "gate", at: now - 60 },
    ];
    expect(rowOf(incidentDetail({ started: now - 100, ended: now - 50, pictures }), null, now).times).toEqual([now - 90, now - 60]);
    expect(rowOf(incidentItem({ started: now - 100 }), null, now).times).toEqual([now - 100]);
  });

  it("turns red where the alarm joined, never quite at an end", () => {
    const joined = (at: number) => rowOf(incidentItem({ started: now - 100, ended: now, alarms: [{ at, mode: "home", sensors: [] }] }), null, now).turned;
    expect(joined(now - 50)).toBeCloseTo(0.5);
    expect(joined(now)).toBeCloseTo(0.12);
    expect(rowOf(incidentItem({ started: now - 100, ended: now }), null, now).turned).toBeNull();
  });
});

describe("the timeline", () => {
  it("goes from the newest down, with every moment apart from the next", () => {
    const { points, boxes, height } = lay([row("a", now - 100, 4), row("b", now - 5000, 40), row("c", now - 9000)]);
    expect(points).toHaveLength(45);
    points.slice(1).forEach((point, index) => {
      expect(point.y).toBeGreaterThan(points[index].y);
      expect(point.s - points[index].s).toBeGreaterThanOrEqual(12);
    });
    expect(points[0]).toMatchObject({ row: 0, moment: 3 });
    expect(boxes[2].y + boxes[2].height).toBeLessThan(height);
  });

  it("keeps one with forty pictures within the view, so the next is never out of reach", () => {
    const { boxes } = lay([row("a", now - 100, 40), row("b", now - 5000)]);
    expect(boxes[0].height).toBeLessThan(VIEW - 70);
  });

  it("puts those of the same second one under the other", () => {
    const { boxes, points } = lay([row("a", now - 100), row("b", now - 100), row("c", now - 100)]);
    expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
    expect(new Set(points.map(({ y }) => y)).size).toBe(3);
  });

  it("folds a long quiet time, and names a new day", () => {
    const quiet = lay([row("a", now - 100), row("b", now - 100 - 6 * 3600)]);
    const longer = lay([row("a", now - 100), row("b", now - 100 - 400 * 24 * 3600)]);
    expect(quiet.gaps[0].height).toBeLessThan(80);
    expect(longer.gaps[0].height).toBeLessThan(100);
    expect(longer.gaps[0].day).toBe(true);
    expect(lay([row("a", now - 100), row("b", now - 400)]).gaps[0].text).toBeNull();
  });

  it("rests where the whole card of the chosen one and the next show", () => {
    const rows = Array.from({ length: 12 }, (_, index) => row(`${index}`, now - index * 8000, 6));
    const geometry = lay(rows);
    geometry.boxes.slice(0, -1).forEach((box, index) => {
      const offset = restAt(geometry, box.from);
      expect(box.y).toBeGreaterThanOrEqual(offset - 0.5);
      expect(geometry.boxes[index + 1].y + 70).toBeLessThanOrEqual(offset + VIEW + 0.5);
    });
    expect(restAt(geometry, 0)).toBe(0);
    expect(restAt(geometry, geometry.height)).toBeLessThanOrEqual(mostOffset(geometry));
    expect(restAt(lay([]), 5)).toBe(0);
  });

  it("finds the moment nearest to a place or a time", () => {
    const { points } = lay([row("a", now - 100, 3), row("b", now - 5000, 3)]);
    expect(nearestPoint(points, points[2].y + 1)).toBe(points[2]);
    expect(nearestPoint([], 4)).toBeNull();
    expect(pointFor(points, 1, now - 4989)).toMatchObject({ row: 1, moment: 1 });
    expect(pointFor(points, 1, null)).toBe(points[3]);
    expect(pointFor(points, 9, now)).toBeNull();
  });

  it("reads one measure from another, and stops at the ends", () => {
    const { points } = lay([row("a", now - 100, 2), row("b", now - 5000, 2)]);
    const [first, second] = points;
    expect(along(points, (first.y + second.y) / 2, "y", "s")).toBeCloseTo((first.s + second.s) / 2);
    expect(along(points, -50, "y", "at")).toBe(first.at);
    expect(along(points, 1e6, "y", "at")).toBe(points[3].at);
    expect(along([], 5, "y", "s")).toBe(0);
  });

  it("leaves out the small pictures when two cards don't fit", () => {
    expect(tooTall([70, 70, 70], 600)).toBe(false);
    expect(tooTall([90, 90], 180)).toBe(true);
    expect(tooTall([90, 90], 0)).toBe(false);
  });

  it("carries a place over when others come and go", () => {
    const [a, b, c] = [row("a", now - 100, 3), row("b", now - 5000, 5), row("c", now - 9000, 3)];
    const laid = (rows: Row[]) => ({ ids: rows.map(({ id }) => id), geometry: lay(rows) });
    const before = laid([b, c]);
    const after = laid([a, b, c]);
    expect(carried(before, before, before.geometry.points[2].y)).toBeCloseTo(before.geometry.points[2].y);
    expect(carried(before, after, before.geometry.points[2].y)).toBeCloseTo(after.geometry.points[5].y, 0);
    const [box] = before.geometry.boxes;
    const gap = carried(before, after, box.y + box.height + 4) ?? 0;
    expect(gap).toBeGreaterThan(after.geometry.boxes[1].y + after.geometry.boxes[1].height);
    expect(gap).toBeLessThanOrEqual(after.geometry.boxes[2].y);
    expect(carried(after, before, after.geometry.points[0].y)).toBeNull();
    expect(carried(laid([]), after, 3)).toBeNull();
  });

  it("says how long it was quiet", () => {
    expect(roundly(40 * 60)).toMatch(/40/);
    expect(roundly(13.4 * 3600)).toBe("13 h");
    expect(roundly(3 * 24 * 3600)).toBe("3 days");
  });
});
