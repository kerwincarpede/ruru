import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { arrange, startLayout, useLayout } from "./layout";

const touch = { coarse: true, folded: false };
const mouse = { coarse: false, folded: false };

describe("which layout there is space for", () => {
  it.each([
    ["a phone", 390, 844, touch, "phone", "bottom"],
    ["a short phone", 390, 664, touch, "phone", "bottom"],
    ["a small phone", 360, 680, touch, "phone", "bottom"],
    ["a large phone", 430, 830, touch, "phone", "bottom"],
    ["a turned phone", 844, 340, touch, "low", "left"],
    ["a closed Fold", 411, 830, touch, "phone", "bottom"],
    ["an open Fold", 859, 850, touch, "top", "bottom"],
    ["a small open Fold", 740, 740, touch, "top", "bottom"],
    ["a turned Fold", 954, 760, touch, "side", "bottom"],
    ["a standing iPad", 834, 1130, touch, "top", "bottom"],
    ["a lying iPad", 1210, 750, touch, "side", "left"],
    ["a standing large iPad", 1024, 1290, touch, "top", "bottom"],
    ["a lying large iPad", 1366, 950, touch, "side", "left"],
    ["a standing iPad mini", 744, 1060, touch, "top", "bottom"],
    ["a lying iPad mini", 1133, 670, touch, "side", "left"],
    ["half an iPad", 507, 750, touch, "phone", "bottom"],
    ["more than half an iPad", 639, 950, touch, "top", "bottom"],
    ["a small computer", 1280, 720, mouse, "desk", "left"],
    ["a computer", 1440, 900, mouse, "desk", "left"],
    ["a large computer", 2560, 1440, mouse, "desk", "left"],
    ["a large touch screen", 1920, 1080, touch, "desk", "left"],
    ["half a computer screen", 960, 1040, mouse, "top", "bottom"],
  ])("fits %s", (_, width, height, pointer, layout, rail) => {
    expect(arrange({ width, height, ...pointer })).toEqual({ layout, rail });
  });

  it("puts the picture above the fold when the phone stands half open", () => {
    expect(arrange({ width: 954, height: 760, coarse: true, folded: true })).toEqual({ layout: "table", rail: "bottom" });
    expect(arrange({ width: 760, height: 954, coarse: true, folded: true }).layout).toBe("top");
  });
});

describe("the layout on the page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("follows the window, and tells once for each change", () => {
    const media = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal("matchMedia", (query: string) => ({ ...media, matches: query === "(pointer: coarse)" }));
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 844);
    const stop = startLayout();
    const { result, unmount } = renderHook(() => useLayout());
    expect(result.current).toEqual({ layout: "phone", rail: "bottom" });
    const before = result.current;

    vi.stubGlobal("innerWidth", 400);
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(result.current).toBe(before);

    vi.stubGlobal("innerWidth", 859);
    vi.stubGlobal("innerHeight", 850);
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(result.current.layout).toBe("top");
    expect(document.documentElement.dataset).toMatchObject({ layout: "top", rail: "bottom" });

    stop();
    vi.stubGlobal("innerWidth", 390);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.dataset.layout).toBe("top");
    unmount();
  });
});
