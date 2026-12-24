import { describe, expect, it, vi } from "vitest";
import { fitWidth, keepOpen, keepWidth, keptOpen, keptWidth, LEAST, MOST } from "./kept";

describe("what is kept of the details", () => {
  it("starts closed and at the usual width", () => {
    expect(keptOpen()).toBe(false);
    expect(keptWidth()).toBeNull();
  });

  it("comes back, until it is reset", () => {
    keepOpen(true);
    keepWidth(512);
    expect(keptOpen()).toBe(true);
    expect(keptWidth()).toBe(512);
    keepOpen(false);
    keepWidth(null);
    expect(keptOpen()).toBe(false);
    expect(keptWidth()).toBeNull();
    expect(window.localStorage).toHaveLength(0);
  });

  it.each(["", "wide", "-5", String(LEAST - 1), String(MOST + 1), "NaN"])("ignores a width of %j", (kept) => {
    window.localStorage.setItem("ruru.details.width", kept);
    expect(keptWidth()).toBeNull();
  });

  it("does without storage", () => {
    const refuse = () => {
      throw new Error("No storage.");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    keepOpen(true);
    keepWidth(500);
    expect(keptOpen()).toBe(false);
    expect(keptWidth()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("fits the room there is, and is never too narrow to read", () => {
    expect(fitWidth(500.4, 900)).toBe(500);
    expect(fitWidth(1000, 700)).toBe(700);
    expect(fitWidth(5000, 5000)).toBe(MOST);
    expect(fitWidth(100, 900)).toBe(LEAST);
    expect(fitWidth(500, 100)).toBe(LEAST);
  });
});
