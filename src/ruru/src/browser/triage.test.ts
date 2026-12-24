import { describe, expect, it } from "vitest";
import type { IncidentItem } from "../app/api";
import { byUrgency, clearable } from "./triage";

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
