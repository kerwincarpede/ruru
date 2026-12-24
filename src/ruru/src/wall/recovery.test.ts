import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SCOUT_MS, SPREAD_MS, serverAnswered, waitForServer } from "./recovery";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("sends one scout early, and the rest keep their own time", () => {
  const first = vi.fn();
  const second = vi.fn();
  waitForServer("a", 20_000, first);
  waitForServer("a", 30_000, second);
  vi.advanceTimersByTime(SCOUT_MS);
  expect(first).toHaveBeenCalledWith(false);
  expect(second).not.toHaveBeenCalled();
  vi.advanceTimersByTime(SCOUT_MS);
  expect(second).toHaveBeenCalledWith(false);
});

it("sends another scout when the first one gives up", () => {
  const second = vi.fn();
  const stop = waitForServer("a", 20_000, vi.fn());
  waitForServer("a", 30_000, second);
  stop();
  stop();
  vi.advanceTimersByTime(SCOUT_MS);
  expect(second).toHaveBeenCalledTimes(1);
});

it("calls everyone waiting for a server that answers, and nobody waiting for another", () => {
  const here = [vi.fn(), vi.fn()];
  const elsewhere = vi.fn();
  here.forEach((go) => waitForServer("a", 30_000, go));
  waitForServer("b", 2_000, elsewhere);
  serverAnswered("a");
  serverAnswered("c");
  vi.advanceTimersByTime(SPREAD_MS);
  here.forEach((go) => expect(go).toHaveBeenCalledExactlyOnceWith(true));
  expect(elsewhere).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2_000);
  expect(elsewhere).toHaveBeenCalledExactlyOnceWith(false);
});
