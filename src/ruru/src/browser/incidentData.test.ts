import { describe, expect, it } from "vitest";
import type { IncidentDetail, IncidentItem } from "../app/api";
import { alarmLine, camerasIn, clipAddress, eventFor, eventNumbers, eventText, marked, matching, nextWaiting, NO_FILTER, playOf, timeline } from "./incidentData";
import { dateValue } from "../app/times";

const at = (day: number, hour = 12) => new Date(2026, 0, day, hour).getTime() / 1000;
const item = (id: string, more: Partial<IncidentItem> = {}): IncidentItem => ({ id, title: "Person at the gate", started: at(5), ended: at(5) + 300, recent: false, cameras: ["front_gate"], threat: "high", picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], ...more });

const items = [
  item("a", { threat: null, summary: "Someone carries a ladder." }),
  item("b", { started: at(3, 23), ended: at(4, 1), cameras: ["driveway", "front_gate"], threat: "none" }),
  item("c", { cameras: ["driveway"], threat: "medium", title: "Van on the driveway" }),
];
it("says which sensor set off the alarm, and never guesses", () => {
  const line = (...alarms: (string[] | null)[]) =>
    alarmLine(item("a", { alarms: alarms.map((names) => ({ at: at(5), mode: null, sensors: names && names.map((name) => ({ name, at: at(5) })) })) }));
  expect(line(["Main gate beam"])).toBe("Alarm: Main gate beam");
  expect(line(["Main gate beam", "Shed"])).toBe("Alarm: Main gate beam, Shed");
  expect(line(["Main gate beam"], ["Main gate beam", "Shed"])).toBe("Alarm: Main gate beam, then Shed");
  expect(line(["Main gate beam"], [], [], ["Shed"])).toBe("Alarm: Main gate beam, then sensor not known, then Shed");
  expect(line([], ["Shed"])).toBe("Alarm: Sensor not known, then Shed");
  expect(line(null, ["Shed"])).toBe("Alarm: Shed");
  expect(line([])).toBe("Alarm: Sensor not known");
  expect(line(null)).toBe("Alarm");
  expect(line()).toBeNull();
});

it("marks what a search found, longest word first", () => {
  expect(marked("Car carried away", "car carried")).toEqual([
    { text: "Car", found: true },
    { text: " ", found: false },
    { text: "carried", found: true },
    { text: " away", found: false },
  ]);
  expect(marked("Fox", " ")).toEqual([{ text: "Fox", found: false }]);
  expect(marked("Fox", "cat")).toEqual([{ text: "Fox", found: false }]);
});

const ids = (filter: Partial<typeof NO_FILTER>) => matching(items, { ...NO_FILTER, ...filter }).map(({ id }) => id);

describe("filtering incidents", () => {
  it("looks for every word in what is shown", () => {
    expect(ids({})).toEqual(["a", "b", "c"]);
    expect(ids({ text: "  LADDER someone" })).toEqual(["a"]);
    expect(ids({ text: "driveway" })).toEqual(["b", "c"]);
    expect(ids({ text: "medium van" })).toEqual(["c"]);
    expect(ids({ text: "ladder van" })).toEqual([]);
  });

  it("narrows by threat, camera and date together", () => {
    expect(ids({ threat: "unknown" })).toEqual(["a"]);
    expect(ids({ threat: "none" })).toEqual(["b"]);
    expect(ids({ camera: "driveway" })).toEqual(["b", "c"]);
    expect(ids({ date: dateValue(at(4)) })).toEqual(["b"]);
    expect(ids({ date: dateValue(at(3)), camera: "driveway" })).toEqual(["b"]);
    expect(ids({ date: "2026-01-06" })).toEqual([]);
  });

  it("leaves only those without an answer, which a report that was asked for never needs", () => {
    const some = [item("a"), item("b", { response: "confirmed" }), item("c", { recent: true })];
    expect(matching(some, { ...NO_FILTER, waiting: true }).map(({ id }) => id)).toEqual(["a"]);
  });

  it("offers each camera once, by name", () => {
    expect(camerasIn(items)).toEqual(["driveway", "front_gate"]);
  });
});

const yard = { at: 110, until: 130, camera: "yard", what: "Person" };
const incident: IncidentDetail = {
  ...item("a", { started: 100, ended: 200 }),
  pictures: [{ token: "p", camera: "yard", at: 90 }],
  events: [{ at: 100, until: null, camera: "", what: "Request: Beam" }, yard, { at: 150, until: null, camera: "gate", what: "Car" }],
  assessments: [{ at: 110, threat: "low", confidence: "low", seen: "", why: "", model: "", pictures: [] }],
  responses: [{ response: "confirmed", at: 300, by: null }],
  report: null,
};

describe("an incident's time", () => {
  it("puts everything in order, with the end", () => {
    expect(timeline(incident).map(({ kind, index }) => `${kind} ${index}`)).toEqual(["event 0", "event 1", "assessment 0", "event 2", "end 0", "response 0"]);
    expect(timeline({ ...incident, ended: null }).some(({ kind }) => kind === "end")).toBe(false);
    expect(timeline({ ...incident, recent: true }).some(({ kind }) => kind === "end")).toBe(false);
  });

  it("numbers and names events", () => {
    const [request, person, car] = incident.events;
    expect(eventNumbers([car, request, person])).toEqual([3, 1, 2]);
    expect(eventText(request)).toBe("Request: Beam");
    expect(eventText(person)).toBe("Person, Yard");
  });

  it("plays the clip of the picture's camera, nearest in time", () => {
    const { events } = incident;
    expect(eventFor(events, { token: "", camera: "yard", at: 500 })).toBe(1);
    expect(eventFor(events, { token: "", camera: "gate", at: 0 })).toBe(2);
    expect(eventFor(events, { token: "", camera: "other", at: 155 })).toBe(2);
    expect(eventFor(events, undefined)).toBe(1);
    expect(eventFor([events[0]], undefined)).toBeNull();
  });

  it("asks for a new clip only while the event goes on", () => {
    expect(clipAddress("1-a", yard, 130)).toBe("/files/1-a/clip-110-130-yard.mp4");
    expect(playOf(yard, null)).toBe(130);
    expect(playOf({ ...yard, until: null }, 200)).toBe(200);
    expect(playOf({ ...yard, until: null }, null)).toBeGreaterThan(1_700_000_000);
  });
});

describe("the next one without an answer", () => {
  const list = [item("new"), item("done", { response: "dismissed" }), item("here"), item("asked", { recent: true }), item("old")];

  it("is an older one first, then the newest", () => {
    expect(nextWaiting(list, "here")).toEqual({ next: list[4], left: 2 });
    expect(nextWaiting(list, "old").next).toBe(list[0]);
    expect(nextWaiting(list, "not listed").next).toBe(list[0]);
    expect(nextWaiting(list.slice(1, 4), "here")).toEqual({ next: null, left: 0 });
  });
});
