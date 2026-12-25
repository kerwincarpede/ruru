import { describe, expect, it } from "vitest";
import { arrange, WIDE, type Place, type Room } from "./arrange";

const stage = { width: 948, height: 381 };
const phone = { width: 390, height: 700 };
const wide = (count: number) => Array.from({ length: count }, () => WIDE);
const tops = (places: Place[]) => new Set(places.map(({ top }) => top)).size;
const covered = (places: Place[]) => places.reduce((all, { width, height }) => all + width * height, 0);

function expectTidy(places: Place[], ratios: number[], { width, height }: Room) {
  expect(places).toHaveLength(ratios.length);
  for (const [index, one] of places.entries()) {
    expect(one.left).toBeGreaterThanOrEqual(0);
    expect(one.top).toBeGreaterThanOrEqual(0);
    expect(one.left + one.width).toBeLessThanOrEqual(width);
    expect(one.top + one.height).toBeLessThanOrEqual(height);
    expect(Math.abs(one.width - one.height * ratios[index]), "the shape of its picture").toBeLessThan(1 + ratios[index]);
    for (const other of places.slice(index + 1)) {
      const apart = one.left + one.width <= other.left || other.left + other.width <= one.left || one.top + one.height <= other.top || other.top + other.height <= one.top;
      expect(apart, "never over another").toBe(true);
    }
  }
}

describe("the tiles", () => {
  it("fit the room in the shape of their pictures, whatever is large", () => {
    const mixed = [WIDE, 4 / 3, WIDE, 9 / 16, 3.5, WIDE, WIDE];
    for (const room of [stage, phone, { width: 1920, height: 1080 }, { width: 700, height: 700 }]) {
      for (let count = 2; count <= mixed.length; count += 1) {
        const ratios = mixed.slice(0, count);
        for (let large = -1; large < count; large += 1) expectTidy(arrange(ratios, room, large), ratios, room);
      }
    }
  });

  it("have one size, in the rows that make them largest", () => {
    expect(tops(arrange(wide(2), stage))).toBe(1);
    expect(tops(arrange(wide(2), phone))).toBe(2);
    expect(tops(arrange(wide(3), { width: 1600, height: 900 }))).toBe(2);
    const heights = arrange(wide(3), stage).map(({ height }) => height);
    expect(Math.max(...heights) - Math.min(...heights), "but for a pixel").toBeLessThanOrEqual(1);
  });

  it("fill nearly all of a wide room when one is large, with the others still easy to see", () => {
    const places = arrange(wide(3), stage, 1);
    expect(places[1].height).toBe(stage.height);
    expect(places[0].height).toBeGreaterThan(stage.height * 0.3);
    expect(places[0].left).toBeGreaterThan(places[1].left);
    expect(covered(places)).toBeGreaterThan(stage.width * stage.height * 0.85);
    expect(covered(places)).toBeGreaterThan(covered(arrange(wide(3), stage)) * 1.5);
  });

  it("go under the large one in a tall room", () => {
    const [large, ...others] = arrange(wide(3), phone, 0);
    expect(large.width).toBe(phone.width);
    expect(tops(others)).toBe(1);
    expect(others[0].top).toBeGreaterThan(large.height);
  });

  it("are one that fills the room, or none before there is room", () => {
    expect(arrange([WIDE], stage)).toEqual([{ left: 0, top: 0, ...stage }]);
    expect(arrange(wide(3), { width: 0, height: 0 }, 1)).toEqual([]);
  });
});
