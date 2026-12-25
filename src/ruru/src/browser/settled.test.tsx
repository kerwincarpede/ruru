import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOUSE_MS, TOUCH_MS, useNear, useSteady } from "./settled";

const of = (...ids: string[]) => ids.map((id) => ({ id }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("a list that stays put", () => {
  it("holds newcomers back until it may move", () => {
    const { result, rerender } = renderHook(({ items, hold }) => useSteady(items, hold), { initialProps: { items: of("b", "a"), hold: true } });
    rerender({ items: of("c", "a", "b"), hold: true });
    expect(result.current.steady).toEqual(of("b", "a"));
    expect(result.current.news).toEqual(of("c"));
    act(() => result.current.settle());
    expect(result.current.steady).toEqual(of("c", "a", "b"));
    rerender({ items: of("d", "a"), hold: false });
    expect(result.current.steady).toEqual(of("d", "a"));
    expect(result.current.news).toEqual([]);
  });

  it("shows the first list at once", () => {
    const { result, rerender } = renderHook(({ items }) => useSteady(items, true), { initialProps: { items: of() } });
    rerender({ items: of("a") });
    expect(result.current.steady).toEqual(of("a"));
  });

  it("moves on to waiting newcomers once every held item is gone", () => {
    const { result, rerender } = renderHook(({ items }) => useSteady(items, true), { initialProps: { items: of("a") } });
    rerender({ items: of("b", "a") });
    expect(result.current.steady).toEqual(of("a"));
    expect(result.current.news).toEqual(of("b"));
    rerender({ items: of("b") });
    expect(result.current.steady).toEqual(of("b"));
    expect(result.current.news).toEqual([]);
  });
});

describe("a hand near the page", () => {
  it("is there for a while after a touch, a scroll, or a mouse over an incident", () => {
    const { result } = renderHook(() => useNear());
    const far = document.body.appendChild(document.createElement("p"));
    const near = document.body.appendChild(document.createElement("button"));
    near.className = "grid-row";
    fireEvent.pointerMove(far, { pointerType: "mouse" });
    fireEvent.keyDown(far, { key: "a" });
    expect(result.current).toBe(false);
    const moves: [() => boolean, number][] = [
      [() => fireEvent.pointerDown(far, { pointerType: "touch" }), TOUCH_MS],
      [() => fireEvent.scroll(window), TOUCH_MS],
      [() => fireEvent.pointerMove(near, { pointerType: "mouse" }), MOUSE_MS],
      [() => fireEvent.keyDown(near, { key: "Tab" }), MOUSE_MS],
    ];
    for (const [move, time] of moves) {
      move();
      expect(result.current).toBe(true);
      act(() => void vi.advanceTimersByTime(time));
      expect(result.current).toBe(false);
    }
  });
});
