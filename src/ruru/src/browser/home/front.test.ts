import { describe, expect, it } from "vitest";
import type { IncidentItem } from "../../app/api";
import { incidentDetail } from "../../test/incidents";
import { dayWords, greeting, happened, heard, lastSeen, shotsOf, shown, sinceThen, sorted, today, when, type Known } from "./front";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 0, day, hour, minute).getTime() / 1000;
const now = at(21, 12);
const item = (id: string, more: Partial<IncidentItem> = {}): IncidentItem => incidentDetail({ id, title: `Title ${id}`, started: at(21, 9), ended: at(21, 9, 5), threat: "none", cameras: ["gate"], ...more });
const alarm = (time: number, ...names: string[]) => ({ at: time, mode: "away" as const, sensors: names.map((name) => ({ name, at: time })) });
const ids = (items: { id: string }[]) => items.map(({ id }) => id);

describe("the time in words", () => {
  it("names the day, with its year only when it is another", () => {
    expect(when(at(21, 9), now)).toBe("Today 09:00");
    expect(when(at(20, 9), now)).toBe("Yesterday 09:00");
    expect(dayWords(at(19, 9), now)).toBe("Mon 19 Jan");
    expect(dayWords(new Date(2025, 11, 24, 9).getTime() / 1000, now)).toBe("24 Dec 2025");
  });

  it("counts from when it began", () => {
    expect([-3, 7, 65, 3600, 3725].map(sinceThen)).toEqual(["0 s ago", "7 s ago", "1 min ago", "1 h 0 min ago", "1 h 2 min ago"]);
  });
});

describe("what Home shows first", () => {
  it("sorts what goes on, what to check and what can wait", () => {
    const items = [
      item("cat"),
      item("van", { threat: "medium" }),
      item("thief", { threat: "high" }),
      item("done", { threat: "high", response: "confirmed" }),
      item("now", { ended: null, threat: "low" }),
      item("rung", { ended: null, threat: "low", alarms: [alarm(at(21, 9), "Gate beam")] }),
      item("seen", { ended: null, threat: "high", response: "dismissed" }),
    ];
    const front = sorted(items);
    expect(ids(front.live)).toEqual(["rung", "now", "seen"]);
    expect(ids(front.check)).toEqual(["thief", "now", "rung", "van"]);
    expect(ids(front.wait)).toEqual(["cat"]);
  });

  it("leads with the first to check, else the newest, and lists the rest", () => {
    const items = [item("a"), item("b", { threat: "high" }), item("c")];
    expect(shown(items, [items[1]])).toEqual({ main: items[1], lately: [items[0], items[2]] });
    expect(shown(items, []).main).toBe(items[0]);
    expect(shown([], [])).toEqual({ main: null, lately: [] });
    expect(shown(Array.from({ length: 30 }, (_, index) => item(`${index}`)), []).lately).toHaveLength(12);
  });

  it("says only what is true", () => {
    const well: Known = { check: 0, agent: true, watching: true, wrong: false, told: true, reached: true };
    const said = (more: Partial<Known>) => Object.values(greeting({ ...well, ...more })).join(", ");
    expect(said({})).toBe("All quiet, scanning");
    expect(said({ check: 1 })).toBe("One to check, awake");
    expect(said({ check: 3 })).toBe("3 to check, awake");
    expect(said({ check: 3, wrong: true })).toBe("3 to check, puzzled");
    expect(said({ check: 3, watching: false })).toBe("3 to check, puzzled");
    expect(said({ watching: false })).toBe("Nobody is watching, puzzled");
    expect(said({ wrong: true })).toBe("Ruru needs attention, puzzled");
    expect(said({ reached: false, wrong: true })).toBe("Out of reach, puzzled");
    expect(said({ told: false, watching: false })).toBe("Checking on Ruru, searching");
    expect(said({ agent: false, watching: false })).toBe("Ruru is running, awake");
  });

  it("says since when it has been quiet", () => {
    expect(lastSeen([], true, now)).toBe("No incidents yet");
    expect(lastSeen([item("report", { recent: true }), item("a")], true, now)).toBe("Nothing new since 09:05");
    expect(lastSeen([item("a", { started: at(20, 22), ended: null })], false, now)).toBe("The last one was yesterday 22:00");
    expect(lastSeen([item("a", { started: at(12, 22), ended: at(12, 23) })], true, now)).toBe("Nothing new since Mon 12 Jan 23:00");
  });

  it("marks today on a line from midnight to midnight", () => {
    const day = today([item("a", { started: at(21, 6), alarms: [alarm(at(21, 6))] }), item("b", { started: at(20, 6) })], now);
    expect(day).toEqual({ marks: [{ id: "a", at: 25, alarm: true }], now: 50, words: "1 incident today" });
    expect(today([item("a"), item("b")], now).words).toBe("2 incidents today");
    expect(today([], now).words).toBe("Quiet today");
  });
});

describe("a live incident", () => {
  it("names the sensors when the alarm went off, and the camera when it did not", () => {
    const rung = alarm(at(21, 9), "Gate beam");
    const first = item("a", { startedBy: { kind: "alarm", camera: null, ...rung }, alarms: [rung], cameras: ["front_gate", "yard"] });
    expect(heard(first)).toEqual({ title: { names: ["Gate beam"] }, about: "Title a", since: at(21, 9), alarm: true });
    const later = item("b", { startedBy: { kind: "camera", camera: "gate", mode: null, sensors: [] }, alarms: [alarm(at(21, 9, 2), "Yard door")] });
    expect(heard(later)).toMatchObject({ title: { names: ["Yard door"] }, since: at(21, 9, 2), alarm: true });
    const seen = { kind: "camera" as const, camera: null, mode: null, sensors: [] };
    expect(heard(item("c", { cameras: ["front_gate"], startedBy: seen }))).toMatchObject({ title: { names: ["Front gate"] }, about: "Title c", alarm: false });
    expect(heard(item("d", { cameras: [], startedBy: seen }))).toMatchObject({ title: { names: ["Title d"] }, about: "", alarm: false });
  });

  it("invents no sensor it was not told", () => {
    const rung = { ...alarm(at(21, 9)), sensors: null };
    expect(heard(item("a", { startedBy: { kind: "alarm", camera: null, ...rung }, alarms: [rung], cameras: ["front_gate"] }))).toMatchObject({ title: { names: ["Title a"] }, about: "Front gate", alarm: true });
  });

  it("shows the newest picture and the ones before it", () => {
    const pictures = [1, 2, 3].map((minute) => ({ token: `t${minute}`, camera: "gate", at: at(21, 9, minute) }));
    const moments = pictures.map(({ camera, at: time }) => ({ camera, at: time }));
    const known = shotsOf(item("a", { moments }), incidentDetail({ pictures }));
    expect(known.newest?.token).toBe("t3");
    expect(known.earlier.map(({ token }) => token)).toEqual(["t2", "t1"]);
    expect(shotsOf(item("a", { moments }), null).newest).toEqual({ ...moments[2], token: null });
    expect(shotsOf(item("a"), null)).toEqual({ newest: null, earlier: [] });
  });

  it("tells what happened, the newest first, and each alarm once", () => {
    const start = at(21, 9);
    const rung = alarm(start, "Gate beam");
    const later = alarm(start + 60, "Yard door");
    const one = item("a", { ended: null, startedBy: { kind: "alarm", camera: null, ...rung }, alarms: [rung, later] });
    const events = [
      { at: start, until: null, camera: "", what: "Request: Gate beam" },
      { at: start + 61, until: null, camera: "", what: "Request: Yard door" },
      { at: start + 30, until: null, camera: "front_gate", what: "Person" },
    ];
    const told = happened(one, incidentDetail({ events }));
    expect(told.map(({ what, where, now: goes }) => [what, where, goes])).toEqual([["Alarm", "Yard door", false], ["Person", "Front gate", true]]);
    expect(happened(one, null)).toHaveLength(1);
  });
});
