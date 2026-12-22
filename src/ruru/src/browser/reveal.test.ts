import { describe, expect, it } from "vitest";
import { scrollFor } from "./reveal";

const reach = (top: number, bottom: number) => ({ top, bottom });
const room = reach(100, 500);

describe("bringing something into view", () => {
  it("stays where it is when all of it shows", () => {
    expect(scrollFor([reach(200, 300)], [reach(320, 400)], room)).toBe(0);
  });

  it("goes just far enough, up or down", () => {
    expect(scrollFor([reach(480, 600)], [], room)).toBe(116);
    expect(scrollFor([reach(20, 80)], [], room)).toBe(-96);
  });

  it("takes along what still fits", () => {
    expect(scrollFor([reach(450, 550)], [reach(560, 700)], room)).toBe(216);
    expect(scrollFor([reach(450, 550)], [reach(560, 900)], room)).toBe(66);
  });

  it("gives up on several things that do not fit together, but shows the start of one", () => {
    expect(scrollFor([reach(100, 200), reach(700, 800)], [], room)).toBeNull();
    expect(scrollFor([reach(300, 900)], [], room)).toBe(184);
  });
});
