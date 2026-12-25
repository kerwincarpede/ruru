import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeOver, FOLLOW_MS, followPath, goBackTo, keep, keptNow, openPath, REFUSED_MS, replacePath, useGuard, useKept, useVisit } from "./history";

const popped = () => new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));

async function back(by = -1): Promise<void> {
  await act(async () => {
    const done = popped();
    window.history.go(by);
    await done;
  });
}

function start(path = "/") {
  window.history.pushState(null, "", path);
  return renderHook(() => useVisit());
}

const at = () => window.location.pathname;

describe("the way back", () => {
  it("goes from page to page, and tells each move once", async () => {
    const { result } = start();
    const { turn } = result.current;
    act(() => openPath("/incidents/all"));
    expect(result.current).toMatchObject({ page: "grid", turn: turn + 1 });
    act(() => openPath("/incidents/all"));
    expect(result.current.turn).toBe(turn + 1);
    await back();
    expect(result.current.page).toBe("home");
    await back(1);
    expect(result.current.page).toBe("grid");
  });

  it("keeps the page beneath settings, however many of its pages were opened", async () => {
    const { result } = start("/wall");
    act(() => openPath("/settings"));
    act(() => openPath("/settings/people"));
    expect(result.current).toMatchObject({ page: "wall", over: { kind: "settings", page: "people" } });
    await back();
    expect(result.current).toMatchObject({ page: "wall", over: { kind: "settings", page: null } });
    act(() => openPath("/settings/updates"));
    await act(async () => {
      const done = popped();
      closeOver();
      await done;
    });
    expect(result.current).toMatchObject({ path: "/wall", page: "wall", over: null });
  });

  it("closes what was opened by its address onto the page it belongs to", () => {
    const { result } = start("/activity/1000-ab");
    expect(result.current).toMatchObject({ page: "incidents", incident: "1000-ab" });
    act(() => closeOver());
    expect(at()).toBe("/incidents/1000-ab");
    act(() => closeOver());
    expect(at()).toBe("/incidents/1000-ab");
  });

  it("changes a settings page without a step to go back over", async () => {
    const { result } = start("/incidents");
    act(() => openPath("/settings/people"));
    act(() => replacePath("/settings/updates"));
    expect(result.current).toMatchObject({ page: "incidents", over: { page: "updates" } });
    await back();
    expect(result.current).toMatchObject({ path: "/incidents", over: null });
  });

  it("closes activity onto the moment chosen in it", async () => {
    const { result } = start("/incidents/1000-ab");
    act(() => openPath("/activity/1000-ab"));
    await act(async () => {
      const done = popped();
      closeOver({ path: "/incidents/900-cd", kept: { at: 905 } });
      await done;
    });
    expect(result.current).toMatchObject({ path: "/incidents/900-cd", over: null });
    expect(keptNow()).toEqual({ at: 905 });
  });

  it("closes a report by going back when it came from the incident, and in place when not", async () => {
    start("/incidents/1000-ab");
    act(() => openPath("/incidents/1000-ab/report"));
    await act(async () => {
      const done = popped();
      goBackTo("/incidents/1000-ab");
      await done;
    });
    expect(at()).toBe("/incidents/1000-ab");
    act(() => openPath("/wall"));
    act(() => openPath("/incidents/1000-ab/report"));
    act(() => goBackTo("/incidents/1000-ab"));
    expect(at()).toBe("/incidents/1000-ab");
    await back();
    expect(at()).toBe("/wall");
  });
});

describe("what a page keeps", () => {
  it("has its filter again after Back, and not on another page", async () => {
    start("/incidents/all");
    const first = renderHook(() => useKept("filter", "all"));
    act(() => first.result.current[1]("alarm"));
    first.unmount();
    act(() => openPath("/incidents/1000-ab"));
    expect(renderHook(() => useKept("filter", "all")).result.current[0]).toBe("all");
    await back();
    expect(renderHook(() => useKept("filter", "all")).result.current[0]).toBe("alarm");
  });
});

describe("an address that follows the timeline", () => {
  let hours = 0;
  beforeEach(() => void vi.useFakeTimers({ now: Date.now() + (hours += 1) * 3_600_000 }));
  afterEach(() => vi.useRealTimers());

  it("is written about three times a second, always with the last incident, and adds no step", () => {
    const { result } = start("/incidents/1000-ab");
    const { turn } = result.current;
    const { length } = window.history;
    const put = vi.spyOn(window.history, "replaceState");
    act(() => {
      for (let step = 0; step < 100; step += 1) {
        followPath(`/incidents/${1000 + step}-ab`, { at: step });
        vi.advanceTimersByTime(10);
      }
      vi.advanceTimersByTime(FOLLOW_MS);
    });
    expect(put.mock.calls.length).toBeLessThanOrEqual(4);
    expect(at()).toBe("/incidents/1099-ab");
    expect(keptNow().at).toBe(99);
    expect(window.history.length).toBe(length);
    expect(result.current).toMatchObject({ incident: "1099-ab", turn });
  });

  it("tries again later when the browser refuses", () => {
    start("/incidents/1000-ab");
    const put = vi.spyOn(window.history, "replaceState").mockImplementationOnce(() => {
      throw new Error("too many");
    });
    act(() => followPath("/incidents/2000-ab"));
    expect(at()).toBe("/incidents/1000-ab");
    act(() => followPath("/incidents/3000-ab"));
    act(() => vi.advanceTimersByTime(REFUSED_MS));
    expect(put).toHaveBeenCalledTimes(2);
    expect(at()).toBe("/incidents/3000-ab");
  });

  it("shows the page it was still on its way to when that one is opened", () => {
    const { result } = start("/incidents/1000-ab");
    act(() => {
      followPath("/incidents/1001-ab");
      followPath("/incidents/1002-ab");
    });
    act(() => openPath("/incidents/1002-ab"));
    expect(at()).toBe("/incidents/1002-ab");
    expect(result.current).toMatchObject({ incident: "1002-ab" });
  });

  it("is up to date before another page opens", () => {
    const { result } = start("/incidents/1000-ab");
    act(() => {
      followPath("/incidents/1001-ab");
      followPath("/incidents/1002-ab");
      openPath("/activity/1002-ab");
    });
    expect(result.current).toMatchObject({ beneath: "/incidents/1002-ab", path: "/activity/1002-ab" });
    act(() => vi.advanceTimersByTime(REFUSED_MS));
    expect(at()).toBe("/activity/1002-ab");
    keep("panel", true);
    expect(keptNow().panel).toBe(true);
  });
});

describe("unsaved changes", () => {
  it("ask before the page goes, by link, by Back and by closing", async () => {
    start("/");
    act(() => openPath("/settings/people"));
    let leave: (() => void) | null = null;
    const ask = vi.fn((go: () => void) => void (leave = go));
    const guard = renderHook(({ unsaved }) => useGuard(unsaved, ask), { initialProps: { unsaved: true } });

    act(() => openPath("/settings/updates"));
    act(() => replacePath("/settings/updates"));
    act(() => closeOver());
    expect(ask).toHaveBeenCalledTimes(3);
    expect(at()).toBe("/settings/people");

    await act(async () => {
      const there = popped();
      window.history.back();
      await there;
      await popped();
    });
    expect(ask).toHaveBeenCalledTimes(4);
    expect(at()).toBe("/settings/people");

    await act(async () => {
      const done = popped();
      leave?.();
      await done;
    });
    expect(at()).toBe("/");
    guard.unmount();
  });

  it("let settings and activity open over the page they are on", () => {
    start("/wall");
    const ask = vi.fn();
    const guard = renderHook(() => useGuard(true, ask));
    act(() => openPath("/settings/people"));
    expect(at()).toBe("/settings/people");
    act(() => openPath("/incidents/all"));
    expect(ask).toHaveBeenCalledOnce();
    expect(at()).toBe("/settings/people");
    guard.unmount();
  });

  it("keeps the first guard active when a second blocking guard is cancelled", () => {
    start("/wall");
    let leaveFirst: (() => void) | null = null;
    let leaveSecond: (() => void) | null = null;
    const askFirst = vi.fn((go: () => void) => void (leaveFirst = go));
    const askSecond = vi.fn((go: () => void) => void (leaveSecond = go));
    const first = renderHook(() => useGuard(true, askFirst));
    act(() => openPath("/settings/people"));
    const second = renderHook(() => useGuard(true, askSecond));

    act(() => openPath("/incidents/all"));
    expect(askFirst).toHaveBeenCalledTimes(1);
    expect(askSecond).not.toHaveBeenCalled();

    act(() => leaveFirst?.());
    expect(askSecond).toHaveBeenCalledTimes(1);
    expect(at()).toBe("/settings/people");

    act(() => openPath("/incidents/all"));
    expect(askFirst).toHaveBeenCalledTimes(2);

    act(() => leaveFirst?.());
    expect(askSecond).toHaveBeenCalledTimes(2);
    act(() => leaveSecond?.());
    expect(at()).toBe("/incidents/all");

    second.unmount();
    first.unmount();
  });

  it("stop the browser from closing the page only while there are any", () => {
    start("/wall");
    const { rerender, unmount } = renderHook(({ unsaved }) => useGuard(unsaved, () => {}), { initialProps: { unsaved: true } });
    const closing = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(true);
    rerender({ unsaved: false });
    expect(closing()).toBe(false);
    unmount();
  });
});
