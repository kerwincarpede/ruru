import { describe, expect, it } from "vitest";
import type { GridItem } from "../wall/layout";
import { arranged, move, resize, sameLayout, scale, settle } from "./arrange";

const box = (i: string, x: number, y: number, w = 6, h = w): GridItem => ({ i, x, y, w, h });
const text = (items: GridItem[]) => items.map(({ i, x, y, w, h }) => `${i} ${x},${y} ${w}x${h}`);
const row = [box("a", 0, 0), box("b", 6, 0), box("c", 0, 6)];

describe("settling", () => {
  it("pulls items up and parts those that overlap, keeping their order", () => {
    expect(text(settle([box("a", 0, 4), box("b", 3, 6), box("c", 12, 9)]))).toEqual(["a 0,0 6x6", "b 3,6 6x6", "c 12,0 6x6"]);
  });

  it("puts the one just moved first in its row", () => {
    expect(text(settle([box("a", 0, 0), box("b", 0, 0)], "b"))).toEqual(["a 0,6 6x6", "b 0,0 6x6"]);
  });
});

describe("making larger or smaller", () => {
  it("keeps the shape and stays on the wall", () => {
    expect(text(scale([box("a", 18, 0)], "a", 2, true))).toEqual(["a 16,0 8x8"]);
    expect(text(scale([box("a", 0, 0, 12, 6)], "a", 4, false))).toEqual(["a 0,0 16x8"]);
    expect(text(scale([box("a", 0, 0, 2)], "a", -2, true))).toEqual(["a 0,0 1x1"]);
  });

  it("changes nothing at the limits, or without the camera", () => {
    const whole = [box("a", 0, 0, 24)];
    expect(scale(whole, "a", 2, true)).toBe(whole);
    expect(scale(whole, "b", 2, true)).toBe(whole);
  });
});

describe("moving a step", () => {
  it("changes places with a neighbour of the same size", () => {
    expect(text(move(row, "a", "right"))).toEqual(["a 6,0 6x6", "b 0,0 6x6", "c 0,6 6x6"]);
    expect(text(move(row, "b", "left"))).toEqual(["a 6,0 6x6", "b 0,0 6x6", "c 0,6 6x6"]);
  });

  it("moves a column where there is none, and stops at the edges", () => {
    expect(text(move(row, "b", "right"))[1]).toBe("b 7,0 6x6");
    expect(move(row, "a", "left")).toBe(row);
    expect(move([box("a", 18, 0)], "a", "right")[0].x).toBe(18);
  });

  it("goes past what is above or below, and nowhere when there is nothing", () => {
    expect(text(move(row, "a", "down"))).toEqual(["a 0,6 6x6", "b 6,0 6x6", "c 0,0 6x6"]);
    expect(text(move(row, "c", "up"))).toEqual(["a 0,6 6x6", "b 6,0 6x6", "c 0,0 6x6"]);
    expect(move(row, "b", "down")).toBe(row);
    expect(move(row, "b", "up")).toBe(row);
    expect(move(row, "gone", "up")).toBe(row);
  });
});

describe("resizing a step", () => {
  it("keeps 16:9 when locked and pushes the others away", () => {
    expect(text(resize(row, "a", "right", true))).toEqual(["a 0,0 7x7", "b 6,7 6x6", "c 0,7 6x6"]);
    expect(text(resize(row, "a", "up", true))[0]).toBe("a 0,0 5x5");
  });

  it("changes one side when free", () => {
    expect(text(resize(row, "b", "right", false))[1]).toBe("b 6,0 7x6");
    expect(text(resize(row, "b", "down", false))[1]).toBe("b 6,0 6x7");
  });

  it("stops at the edges and at one unit", () => {
    const wide = [box("a", 0, 0, 24)];
    expect(resize(wide, "a", "right", true)).toBe(wide);
    const small = [box("a", 0, 0, 1)];
    expect(resize(small, "a", "left", false)).toBe(small);
    expect(resize(small, "gone", "left", false)).toBe(small);
  });
});

describe("a layout to arrange", () => {
  it("has a place for every camera that is not hidden, and keeps stream choices", () => {
    const layout = { tiles: [{ camera: "a", x: 0, y: 6, w: 12, h: 12, stream: "main" as const }], hidden: ["b"] };
    expect(arranged(["a", "b", "c"], layout)).toEqual({
      tiles: [
        { camera: "a", x: 0, y: 0, w: 12, h: 12, stream: "main" },
        { camera: "c", x: 0, y: 12, w: 12, h: 12, stream: undefined },
      ],
      hidden: ["b"],
    });
  });

  it("is the same with the same places", () => {
    const layout = arranged(["a"], undefined);
    expect(sameLayout(layout, arranged(["a"], { tiles: [], hidden: [] }))).toBe(true);
    expect(sameLayout(layout, { ...layout, hidden: ["b"] })).toBe(false);
  });
});
