import { describe, expect, it } from "vitest";
import { carried, mapTimes, waited } from "./time";

const PACE = { easy: 20, total: 12, before: 1.5, after: 1.5 };

describe("the clock of the diagram", () => {
  it("runs evenly over what happened, and there and back", () => {
    const map = mapTimes([100, 110, 120], PACE);
    expect(map.toPlay(100)).toBe(1.5);
    expect(map.toPlay(110)).toBeCloseTo(6);
    expect(map.toPlay(120)).toBeCloseTo(10.5);
    expect(map.toTime(6)).toBeCloseTo(110);
    expect(map.folds).toEqual([]);
  });

  it("holds at the first and the last moment", () => {
    const map = mapTimes([100, 120], PACE);
    expect(map.toTime(0)).toBe(100);
    expect(map.toTime(12)).toBe(120);
    expect(map.toPlay(5000)).toBeCloseTo(10.5);
  });

  it("folds a long wait, and says how long it was", () => {
    const map = mapTimes([0, 10, 7210, 7220], PACE);
    expect(map.folds).toHaveLength(1);
    expect(map.folds[0].wait).toBe(7200);
    expect(map.folds[0].to - map.folds[0].from).toBeLessThan(6);
  });

  it("has a length when everything happened in one second", () => {
    const map = mapTimes([100, 100], PACE);
    expect(map.total).toBe(4);
    expect(map.toPlay(100)).toBe(1.5);
  });

  it("keeps the time shown when more becomes known", () => {
    const before = mapTimes([100, 110, 120], PACE);
    const after = mapTimes([100, 110, 120, 400], PACE);
    expect(after.toTime(carried(before, after, before.toPlay(110), false))).toBeCloseTo(110);
    expect(carried(before, after, 0.5, false)).toBe(0.5);
  });

  it("stays at now while an incident goes on, and stays put when moved back", () => {
    const before = mapTimes([100, 110, 120], PACE);
    const after = mapTimes([100, 110, 125], PACE);
    expect(after.toTime(carried(before, after, 12, true))).toBe(125);
    expect(after.toTime(carried(before, after, before.toPlay(110), true))).toBeCloseTo(110);
  });

  it.each([[20, "1 min"], [600, "10 min"], [7200, "2 h"], [86_400, "1 day"], [200_000, "2 days"]])("says a wait of %d seconds as %s", (seconds, text) => {
    expect(waited(seconds)).toBe(text);
  });
});
