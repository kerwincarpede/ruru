import { describe, expect, it } from "vitest";
import type { GridItem } from "../../wall/layout";
import { arranged, boardHeight, boxOf, carried, equal, inOrder, move, oneLarge, placeOf, resize, sameLayout, scale, settle, shapeOf, spanOf, stretched, swap, tallerFor } from "./arrange";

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

describe("carrying to another place", () => {
  const wall = [box("big", 0, 0, 16), box("a", 16, 0, 8), box("b", 16, 8, 8)];

  it("swaps places and sizes with the camera under the pointer, and moves no other", () => {
    expect(text(swap(wall, "a", "big"))).toEqual(["big 16,0 8x8", "a 0,0 16x16", "b 16,8 8x8"]);
    expect(carried(wall, "a", { x: 3, y: 12 }, { x: 0, y: 9 })).toEqual({ next: swap(wall, "a", "big"), onto: "big" });
  });

  it("fits an empty place under the pointer, wherever the camera was held", () => {
    const gap = [box("a", 0, 0, 8), box("b", 8, 0, 8), box("c", 16, 0, 8), box("d", 0, 8, 8)];
    const plan = carried(gap, "a", { x: 17, y: 9 }, { x: 14.8, y: 2 });
    expect(plan?.spot).toEqual({ x: 16, y: 8, w: 8, h: 8 });
    expect(text(plan?.next ?? [])).toEqual(["a 16,8 8x8", "b 8,0 8x8", "c 16,0 8x8", "d 0,0 8x8"]);
  });

  it("lines up with a nearby edge, and otherwise stays where it is held", () => {
    const loose = [box("a", 0, 0, 8), box("b", 8, 0, 8), box("c", 0, 8, 8)];
    expect(carried(loose, "c", { x: 17, y: 20 }, { x: 14.9, y: 20 })?.spot).toEqual({ x: 16, y: 0, w: 8, h: 8 });
    expect(carried(loose, "c", { x: 14, y: 20 }, { x: 11, y: 20 })?.spot).toEqual({ x: 11, y: 8, w: 8, h: 8 });
  });

  it("goes nowhere without room, outside the wall, or back to its own place", () => {
    const tight = [box("a", 0, 0, 12), box("b", 12, 0, 8), box("c", 0, 12, 24)];
    expect(carried(tight, "a", { x: 22, y: 3 }, { x: 12, y: 0 })).toBeNull();
    expect(carried(wall, "a", { x: -1, y: 3 }, { x: 0, y: 0 })).toBeNull();
    expect(carried(wall, "a", { x: 17, y: 3 }, { x: 15, y: 1 })).toBeNull();
    expect(carried(wall, "gone", { x: 1, y: 1 }, { x: 0, y: 0 })).toBeNull();
  });
});

describe("dragging the corner", () => {
  it("follows the longer way when locked, and both when free", () => {
    expect(stretched(row, "b", { x: 1, y: 3.2 }, true)?.spot).toEqual({ x: 6, y: 0, w: 9, h: 9 });
    expect(stretched(row, "b", { x: 1, y: 3.2 }, false)?.spot).toEqual({ x: 6, y: 0, w: 7, h: 9 });
  });

  it("changes nothing for less than half a step, or without the camera", () => {
    expect(stretched(row, "b", { x: 0.4, y: 0.2 }, true)).toBeNull();
    expect(stretched(row, "gone", { x: 4, y: 4 }, true)).toBeNull();
  });
});

describe("saying where a camera is", () => {
  it("names the place and the width", () => {
    const said = (x: number, y: number, w: number, rows = 24) => placeOf({ x, y, w, h: w }, rows);
    expect([said(0, 0, 8), said(8, 8, 8), said(16, 16, 8), said(8, 0, 8), said(0, 8, 8)]).toEqual(["Top left", "Centre", "Bottom right", "Top centre", "Middle left"]);
    expect([said(0, 0, 24), said(12, 0, 12, 12), said(6, 0, 6)]).toEqual(["Whole wall", "Right", "Top, left of centre"]);
    expect(said(12, 0, 6)).toBe("Top, right of centre");
    expect([spanOf(8), spanOf(24), spanOf(10)]).toEqual(["⅓ width", "Full width", "42% width"]);
  });
});

describe("the ready shapes", () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => box(`c${index}`, (index % 4) * 6, Math.floor(index / 4) * 6));
  const inside = (items: GridItem[]) => items.every((one) => one.x >= 0 && one.x + one.w <= 24 && !items.some((other) => other !== one && one.x < other.x + other.w && other.x < one.x + one.w && one.y < other.y + other.h && other.y < one.y + one.h));

  it.each([1, 2, 3, 4, 5, 6, 8, 10, 13, 16, 25])("keep all of %i cameras on the wall, none over another", (count) => {
    const items = many(count);
    const same = equal(items);
    const large = oneLarge(items, items[count - 1].i);
    expect(inside(same) && inside(large)).toBe(true);
    expect(same.map(({ i }) => i)).toEqual(items.map(({ i }) => i));
    expect(large.map(({ i }) => i)).toEqual(items.map(({ i }) => i));
    expect(shapeOf(same)).toEqual({ kind: "equal" });
    if (count > 1) expect(shapeOf(large)).toEqual({ kind: "large", camera: items[count - 1].i });
    expect(settle(large)).toEqual(large);
  });

  it("keep the order the cameras had", () => {
    const items = [box("b", 6, 0), box("a", 0, 0), box("c", 0, 6)];
    expect(inOrder(equal(items)).map(({ i }) => i)).toEqual(["a", "b", "c"]);
    expect(inOrder(oneLarge(items, "c")).map(({ i }) => i)).toEqual(["c", "a", "b"]);
  });

  it("are told from a wall of one's own", () => {
    expect(shapeOf([box("a", 0, 0, 12), box("b", 12, 0, 8), box("c", 12, 8, 4)])).toEqual({ kind: "own" });
    expect(shapeOf([])).toEqual({ kind: "equal" });
  });
});

describe("a wall for fingers", () => {
  it("draws every camera at least 44 px high, and stays as it is when they are", () => {
    const small = [box("a", 0, 0, 4), box("b", 4, 0, 4), box("c", 0, 4, 20)];
    const taller = tallerFor(small, 375, 44, false);
    expect(boxOf(small[0], 375, taller).height).toBeGreaterThanOrEqual(43.9);
    expect(tallerFor(small, 1200, 44, false)).toBe(1);
    expect(tallerFor(small, 375, 0, false)).toBe(1);
  });

  it("fills the screen's shape for a short wall, and never doubles past twice", () => {
    expect(tallerFor([box("a", 0, 0, 8), box("b", 8, 0, 16)], 1200, 0, true)).toBe(4 / 3);
    expect(tallerFor([box("a", 0, 0, 2)], 375, 44, true)).toBe(2);
    expect(boardHeight(375, 24, 2)).toBeGreaterThan(boardHeight(375, 24) * 1.9);
  });
});
