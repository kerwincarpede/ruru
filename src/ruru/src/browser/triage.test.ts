import { describe, expect, it } from "vitest";
import type { IncidentItem } from "../app/api";
import { byUrgency, clearable, headline, runs, stillGoing, tally } from "./triage";

const now = new Date(2026, 0, 5, 12).getTime() / 1000;
const item = (id: string, more: Partial<IncidentItem> = {}): IncidentItem => ({ id, title: id, started: now - 3600, ended: now - 3000, recent: false, cameras: ["gate"], threat: "none", picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], ...more });
const ids = (items: IncidentItem[]) => items.map(({ id }) => id);

describe("what may be cleared together", () => {
  it("takes only finished, harmless incidents without an answer", () => {
    const items = [
      item("none"),
      item("low", { threat: "low" }),
      item("medium", { threat: "medium" }),
      item("high", { threat: "high" }),
      item("unknown", { threat: null }),
      item("going", { ended: null }),
      item("checking", { doing: { what: "checking", since: now, pictures: 1 } }),
      item("answered", { response: "dismissed" }),
      item("report", { recent: true }),
    ];
    expect(ids(items.filter(clearable))).toEqual(["none", "low"]);
  });
});

describe("what comes first", () => {
  it("puts what goes on now and what is serious first, then the newest", () => {
    const items = [
      item("cat"),
      item("low", { threat: "low" }),
      item("porch", { threat: null, started: now - 7200 }),
      item("medium", { threat: "medium" }),
      item("cat outside now", { ended: null }),
      item("break-in", { threat: "high" }),
      item("just begun", { ended: null, threat: null }),
      item("done", { threat: "high", response: "confirmed" }),
    ];
    expect(ids(byUrgency(items))).toEqual(["just begun", "break-in", "cat outside now", "medium", "porch", "low", "cat"]);
  });
});

describe("the state of the home in words", () => {
  const said = (...items: IncidentItem[]) => {
    const { title, text } = headline(items, now);
    return `${title} | ${text}`;
  };
  it("says what happens now, then what needs an answer", () => {
    expect(said(item("a", { ended: null }))).toBe("Something is happening now | Nothing else is waiting for you.");
    expect(said(item("a", { ended: null }), item("b"), item("c"))).toBe("Something is happening now | 2 other incidents wait for your answer.");
    expect(said(item("a", { threat: "high" }))).toBe("1 thing needs you | Nothing else is waiting for you.");
    expect(said(item("a", { threat: "high" }), item("b", { threat: null }), item("c"))).toBe("2 things need you | The most serious comes first. 1 more looks harmless.");
  });

  it("never says that nothing else waits when something does", () => {
    const high = { threat: "high" as const };
    expect(said(item("a", high), item("b", high), item("c", high))).toBe("3 things need you | The most serious comes first.");
    expect(said(item("a", { ended: null }), item("b", { ended: null }))).toBe("2 things are happening now | The most serious comes first.");
    expect(said(item("a", high), item("b"))).toBe("1 thing needs you | 1 more looks harmless.");
  });

  it("names the high threats that wait below what happens now", () => {
    const going = item("a", { ended: null, threat: "medium" });
    const high = { threat: "high" as const };
    expect(said(going, item("b", high))).toBe("Something is happening now | 1 high threat also waits for your answer.");
    expect(said(going, item("b", high), item("c"))).toBe("Something is happening now | 2 other incidents wait for your answer, 1 high threat among them.");
    expect(said(going, item("b", high), item("c", high), item("d"))).toBe("Something is happening now | 3 other incidents wait for your answer, 2 high threats among them.");
  });

  it("is not quiet until an incident that has an answer is over", () => {
    const going = { ended: null, response: "dismissed" as const };
    expect(said(item("a", going))).toBe("Something is still going on | It already has an answer. Nothing else needs you.");
    expect(headline([item("a", going)], now).calm).toBe(false);
    expect(said(item("a", going), item("b"))).toBe("Something is still going on | It already has an answer. 1 harmless incident waits for yours.");
    expect(said(item("a", going), item("b", going))).toBe("2 things are still going on | They already have answers. Nothing else needs you.");
    expect(said(item("a", going), item("b", { threat: "high" }))).toBe("1 thing needs you | Nothing else is waiting for you.");
    expect([item("open", { ended: null }), item("report", { ...going, recent: true }), item("over", { response: "dismissed" })].some(stillGoing)).toBe(false);
  });

  it("is quiet when only harmless ones wait, and calm when all have an answer", () => {
    const done = { response: "dismissed" as const };
    expect(said(item("a"), item("b"))).toBe("All quiet | 2 harmless incidents wait for your answer.");
    expect(headline([item("a")], now).calm).toBe(false);
    expect(headline([item("a", done)], now).calm).toBe(true);
    expect(said(item("a", done))).toBe("All quiet | Nothing needs you. 1 incident in the last 24 hours, answered.");
    expect(said(item("a", done), item("b", done))).toBe("All quiet | Nothing needs you. 2 incidents in the last 24 hours, all answered.");
    expect(said(item("a", { ...done, started: now - 200_000, ended: now - 199_000 }))).toBe("All quiet | Nothing needs you. Nothing has happened in the last 24 hours.");
    expect(said()).toMatch(/^All quiet \| There have been no incidents yet/);
  });
});

describe("a day in the list", () => {
  it("counts what matters", () => {
    expect(tally([item("a", { response: "dismissed" })])).toBe("1 incident");
    expect(tally([item("a"), item("b", { threat: "high" }), item("c", { threat: "medium", response: "confirmed" })])).toBe("3 incidents, 1 high, 1 medium, 2 to answer");
  });

  it("folds three or more harmless ones in a row that were all fine", () => {
    const fine = (id: string) => item(id, { response: "dismissed" });
    const items = [fine("a"), fine("b"), item("open"), fine("c"), fine("d"), fine("e"), item("concern", { response: "confirmed" })];
    expect(runs(items, () => false).map((run) => [run.folded, ids(run.items).join(" ")])).toEqual([
      [false, "a b"],
      [false, "open"],
      [true, "c d e"],
      [false, "concern"],
    ]);
    expect(runs(items, ({ id }) => id === "d").some((run) => run.folded)).toBe(false);
  });
});
