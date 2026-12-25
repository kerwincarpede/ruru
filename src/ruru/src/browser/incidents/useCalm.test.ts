import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCalm } from "./useCalm";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const pass = (time: number) => act(() => vi.advanceTimersByTime(time));

it("rests while it plays, and the tap that wakes it does nothing else", () => {
  const { result, rerender } = renderHook(({ on }) => useCalm(on), { initialProps: { on: true } });
  const tap = () => {
    act(() => result.current.wake());
    act(() => void window.dispatchEvent(new Event("pointerup")));
    return result.current.woke();
  };
  expect(result.current.calm).toBe(false);
  expect(tap()).toBe(false);
  pass(3000);
  expect(result.current.calm).toBe(true);
  expect(tap()).toBe(true);
  expect(result.current.calm).toBe(false);
  expect(tap()).toBe(false);
  act(() => result.current.wake());
  pass(9000);
  expect(result.current.calm).toBe(false);
  act(() => void window.dispatchEvent(new Event("pointerup")));
  pass(3000);
  expect(result.current.calm).toBe(true);
  rerender({ on: false });
  pass(3000);
  expect(result.current.calm).toBe(false);
});
