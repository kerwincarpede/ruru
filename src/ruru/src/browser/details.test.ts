import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignedOut } from "../app/bridge";
import { incidentDetail } from "../test/incidents";
import { createDetails, DetailsContext, SETTLED_MS, useDetail, useDetailsOf, useKnownDetail } from "./details";

const ask = vi.fn(async (id: string) => incidentDetail({ id }));

describe("the details read so far", () => {
  beforeEach(() => void ask.mockClear());

  it("asks once for the same incident at the same time, and keeps the newest sixty", async () => {
    const details = createDetails(ask);
    const told = vi.fn();
    details.subscribe(told);
    await Promise.all([details.load("a"), details.load("a")]);
    expect(ask).toHaveBeenCalledOnce();
    expect(told).toHaveBeenCalledOnce();
    for (let n = 0; n < 60; n += 1) await details.load(`${n}`);
    expect(details.get("a").detail).toBeNull();
    expect(details.get("59").detail?.id).toBe("59");
    expect(details.get(null).detail).toBeNull();
  });

  it("keeps the last answer beside what went wrong, and leaves signing out to the page", async () => {
    const details = createDetails(ask);
    await details.load("a");
    ask.mockRejectedValueOnce(new Error("Ruru can’t be reached."));
    await expect(details.load("a")).rejects.toThrow();
    expect(details.get("a")).toMatchObject({ detail: { id: "a" }, error: "Ruru can’t be reached." });
    details.replace(incidentDetail({ id: "a", response: "dismissed" }));
    expect(details.get("a")).toMatchObject({ detail: { response: "dismissed" }, error: null });
    ask.mockRejectedValueOnce(new SignedOut());
    await expect(details.load("a")).rejects.toThrow();
    expect(details.get("a").error).toBeNull();
  });

  it("ignores an older refresh after making a video or deleting an incident", async () => {
    const details = createDetails(ask);
    const old = details.load("a");
    const gone = details.load("b");
    details.replace(incidentDetail({ id: "a", video: "making" }));
    details.forget("b");
    await Promise.all([old, gone]);
    expect(details.get("a").detail?.video).toBe("making");
    expect(details.get("b").detail).toBeNull();
  });

  it("keeps a newer refresh when an outdated request fails", async () => {
    const details = createDetails(ask);
    ask.mockRejectedValueOnce(new Error("Offline"));
    const old = details.load("a");
    details.replace(incidentDetail({ id: "a", video: "making" }));
    const fresh = details.load("a");
    await expect(old).rejects.toThrow("Offline");
    await fresh;
    expect(details.get("a")).toMatchObject({ detail: { id: "a", video: null }, error: null });
  });

  it("forgets one that was deleted", async () => {
    const details = createDetails(ask);
    await Promise.all([details.load("a"), details.load("b")]);
    const told = vi.fn();
    details.subscribe(told);
    details.forget("a");
    expect([...details.all().keys()]).toEqual(["b"]);
    expect(told).toHaveBeenCalledOnce();
  });
});

describe("reading details on a page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    ask.mockClear();
  });
  afterEach(() => void vi.useRealTimers());

  const inside = () => {
    const details = createDetails(ask);
    return ({ children }: { children: ReactNode }) => createElement(DetailsContext, { value: details }, children);
  };

  it("follows the one asked for, slowly once it is over", async () => {
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => [useDetail(id, true), useKnownDetail(id)] as const, { wrapper: inside(), initialProps: { id: null as string | null } });
    expect(ask).not.toHaveBeenCalled();
    rerender({ id: "a" });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current[0].detail?.id).toBe("a");
    expect(result.current[1]?.id).toBe("a");
    await act(() => vi.advanceTimersByTimeAsync(SETTLED_MS));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("reads several once each", async () => {
    const { result, rerender } = renderHook(({ ids }) => useDetailsOf(ids), { wrapper: inside(), initialProps: { ids: ["a", "b"] } });
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender({ ids: ["a", "b", "c"] });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect([...result.current.keys()]).toEqual(["a", "b", "c"]);
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
