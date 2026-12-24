import { describe, expect, it } from "vitest";
import { fitted, kept, MOST, turned, WHOLE, zoomed } from "./zoom";

const box = { width: 400, height: 800 };
const picture = { width: 1600, height: 900 };

describe("a zoomed picture", () => {
  it("fits its box whole", () => {
    expect(fitted(box, picture)).toEqual({ width: 400, height: 225 });
    expect(fitted(box, { width: 0, height: 0 })).toEqual({ width: 400, height: 225 });
  });

  it("keeps the point under the fingers still", () => {
    const view = zoomed(WHOLE, 2, { x: 100, y: 0 }, box, picture);
    expect(view).toEqual({ scale: 2, x: -100, y: 0 });
    expect(zoomed(view, 0.1, { x: 100, y: 0 }, box, picture)).toEqual(WHOLE);
    expect(zoomed(view, 50, { x: 0, y: 0 }, box, picture).scale).toBe(MOST);
  });

  it("never leaves the box", () => {
    expect(kept({ scale: 2, x: 900, y: 50 }, box, picture)).toEqual({ scale: 2, x: 200, y: 0 });
    expect(kept({ scale: 4, x: -900, y: -900 }, box, picture)).toEqual({ scale: 4, x: -600, y: -50 });
  });
});

describe("a swipe", () => {
  it("turns when it is far or quick enough", () => {
    expect(turned(-80, 900, 400)).toBe(1);
    expect(turned(80, 900, 400)).toBe(-1);
    expect(turned(-30, 50, 400)).toBe(1);
    expect(turned(30, 900, 400)).toBe(0);
    expect(turned(10, 5, 400)).toBe(0);
  });
});
