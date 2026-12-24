import { describe, expect, it } from "vitest";
import { fitted, kept, MOST, WHOLE, zoomed } from "./zoom";

const box = { width: 400, height: 300 };
const picture = { width: 1600, height: 900 };

describe("a zoomed picture", () => {
  it("fits its box whole", () => {
    expect(fitted(box, picture)).toEqual({ width: 400, height: 225 });
    expect(fitted({ width: 160, height: 90 }, { width: 0, height: 0 })).toEqual({ width: 160, height: 90 });
  });

  it("keeps the point under the fingers still", () => {
    const at = { x: 100, y: 40 };
    const view = zoomed(WHOLE, 3, at, box, picture);
    expect((at.x - view.x) / view.scale).toBeCloseTo(100);
    expect((at.y - view.y) / view.scale).toBeCloseTo(40);
  });

  it("never leaves the box, nor gets too close or smaller than whole", () => {
    const far = kept({ scale: 2, x: 9999, y: -9999 }, box, picture);
    expect(far).toEqual({ scale: 2, x: 200, y: -75 });
    expect(zoomed(WHOLE, 100, { x: 0, y: 0 }, box, picture).scale).toBe(MOST);
    expect(zoomed({ scale: 2, x: 50, y: 0 }, 0.1, { x: 0, y: 0 }, box, picture)).toBe(WHOLE);
  });
});
