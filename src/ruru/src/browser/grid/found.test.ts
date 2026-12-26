import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncidentItem } from "../../app/api";
import { dateValue } from "../../app/times";
import { incidentDetail } from "../../test/incidents";
import { ALL, byDay, cameraOptions, chosenIn, dayOptions, found, narrowed, type Wanted } from "./found";
import { keepView, keptView } from "./view";

const at = (day: number, hour = 12) => new Date(2026, 0, day, hour).getTime() / 1000;
const now = at(6);
const item = (id: string, more: Partial<IncidentItem> = {}): IncidentItem => incidentDetail({ id, title: "Person at the gate", started: at(5), ended: at(5) + 300, cameras: ["front_gate"], threat: "high", summary: "", ...more });
const rung = { at: at(5), mode: "away" as const, sensors: [{ name: "Gate beam", at: at(5) }] };

const items = [
  item("a", { threat: null, summary: "Someone carries a ladder." }),
  item("b", { started: at(3, 23), ended: at(4, 1), cameras: ["driveway", "front_gate"], threat: "none", title: "Cat" }),
  item("c", { cameras: ["driveway"], threat: "medium", title: "Van on the driveway", startedBy: { kind: "alarm", camera: null, ...rung }, alarms: [rung], response: "confirmed" }),
  item("d", { started: at(3, 9), ended: null, cameras: ["yard"], title: "Fox" }),
];
const ids = (wanted: Partial<Wanted>, stays?: (item: IncidentItem) => boolean) => found(items, { ...ALL, ...wanted }, now, stays).map(({ id }) => id);

describe("finding an incident", () => {
  it("looks for every word, in what one sees of it and in what the AI said", () => {
    expect(ids({ text: "  LADDER person " })).toEqual(["a"]);
    expect(ids({ text: "driveway" })).toEqual(["b", "c"]);
    expect(ids({ text: "gate beam" })).toEqual(["c"]);
    expect(ids({ text: "medium" })).toEqual(["c"]);
    expect(ids({ text: "sat 3" })).toEqual(["b", "d"]);
    expect(ids({ text: "ladder driveway" })).toEqual([]);
  });

  it("narrows by threat, camera and every day it went on", () => {
    expect(ids({ threat: "unknown" })).toEqual(["a"]);
    expect(ids({ threat: "none" })).toEqual(["b"]);
    expect(ids({ camera: "front_gate" })).toEqual(["a", "b"]);
    expect(ids({ day: dateValue(at(4)) })).toEqual(["b", "d"]);
    expect(ids({ day: dateValue(at(3)), camera: "yard" })).toEqual(["d"]);
  });

  it("knows the alarms and what is to be checked, and keeps one answered just now", () => {
    expect(ids({ kind: "alarm" })).toEqual(["c"]);
    expect(ids({ kind: "check" })).toEqual(["a", "d"]);
    expect(ids({ kind: "check" }, ({ id }) => id === "c")).toEqual(["a", "c", "d"]);
    expect(ids({ kind: "alarm" }, ({ id }) => id === "a")).toEqual(["c"]);
  });

  it("counts what was chosen", () => {
    expect(narrowed(ALL)).toBe(false);
    expect(narrowed({ ...ALL, text: "  " })).toBe(false);
    expect(narrowed({ ...ALL, text: "cat" })).toBe(true);
    expect(narrowed({ ...ALL, kind: "alarm" })).toBe(true);
    expect(chosenIn({ ...ALL, kind: "alarm", text: "cat", day: "2026-01-03", threat: "high" })).toBe(2);
  });
});

describe("what one can choose", () => {
  it("offers each day of an overnight incident even if no other one started that day", () => {
    const overnight = [items[1]];
    const days = dayOptions(overnight, "any", now).slice(1);
    expect(days.map(({ value }) => value)).toEqual([dateValue(at(4)), dateValue(at(3))]);
    for (const { value } of days) expect(found(overnight, { ...ALL, day: value }, now)).toEqual(overnight);
  });

  it("offers the cameras and days there are, and keeps a chosen one that is gone", () => {
    expect(cameraOptions(items, "any").map(({ label }) => label)).toEqual(["Any camera", "Driveway", "Front gate", "Yard"]);
    expect(cameraOptions(items, "side_door").map(({ label }) => label)).toContain("Side door");
    expect(dayOptions(items, "any", now).map(({ label }) => label)).toEqual(["Any day", "Today", "Yesterday", "Sun 4 Jan", "Sat 3 Jan"]);
    expect(dayOptions(items, "2025-12-30", now).at(-1)).toEqual({ value: "2025-12-30", label: "30 Dec 2025" });
  });

  it("puts them together by day", () => {
    expect(byDay(items, now).map(({ day, items: of }) => [day, of.length])).toEqual([["Yesterday", 1], ["Sat 3 Jan", 1], ["Yesterday", 1], ["Sat 3 Jan", 1]]);
    expect(byDay([], now)).toEqual([]);
  });
});

describe("the grid or the list", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("remembers which", () => {
    expect(keptView()).toBe("grid");
    keepView("list");
    expect(keptView()).toBe("list");
  });

  it("does without a memory", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("no storage");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("no storage");
    });
    keepView("list");
    expect(keptView()).toBe("grid");
  });
});
