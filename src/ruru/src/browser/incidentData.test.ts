import { describe, expect, it } from "vitest";
import type { IncidentDetail, IncidentItem } from "../app/api";
import { clipAddress, clipLength, clipsAfter, eventKeys, eventNumbers, eventText, findClip, marked, playOf, timeline } from "./incidentData";

const at = (day: number, hour = 12) => new Date(2026, 0, day, hour).getTime() / 1000;
const item = (id: string, more: Partial<IncidentItem> = {}): IncidentItem => ({ id, title: "Person at the gate", started: at(5), ended: at(5) + 300, recent: false, cameras: ["front_gate"], threat: "high", picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], ...more });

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

const yard = { at: 110, until: 130, camera: "yard", what: "Person" };
const incident: IncidentDetail = {
  ...item("a", { started: 100, ended: 200 }),
  pictures: [{ token: "p", camera: "yard", at: 90 }],
  events: [{ at: 100, until: null, camera: "", what: "Request: Beam" }, yard, { at: 150, until: null, camera: "gate", what: "Car" }],
  assessments: [{ at: 110, threat: "low", confidence: "low", seen: "", why: "", model: "", pictures: [] }],
  responses: [{ response: "confirmed", at: 300, by: null }],
  report: null,
  footage: null,
  video: null,
  edit: null,
};

describe("the length of a clip", () => {
  it("has 5 seconds more at each end, and is never over 5 minutes", () => {
    const event = { at: 1000, until: null, camera: "gate", what: "Person" };
    expect([1020, 1290, 1600].map((over) => clipLength(event, over))).toEqual([30, 300, 300]);
  });
});

describe("a clip that was chosen", () => {
  const gate = { at: 150, until: 160, camera: "gate", what: "Car" };
  const again = { ...yard, at: 170, until: 180 };

  it("is found by its camera and start, however the list has changed", () => {
    expect(findClip([gate, { ...yard, until: 140, what: "Alert: Person" }], yard)).toBe(1);
    expect(findClip([{ ...yard, until: 115 }, yard], yard)).toBe(1);
  });

  it("is in the event that took its time, or nowhere", () => {
    expect(findClip([gate, { ...yard, at: 100, until: 180 }], yard)).toBe(1);
    expect(findClip([{ ...gate, at: 110 }, again], yard)).toBe(-1);
    expect(clipsAfter({ ...incident, events: [again, { ...yard, at: 50, until: 60 }, gate] }, yard)).toEqual([2, 0]);
  });

  it("has a key of its own, also beside another of the same second", () => {
    expect(eventKeys([yard, gate, yard])).toEqual(["110 yard 0", "150 gate 0", "110 yard 1"]);
  });
});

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

  it("asks for a new clip only while the event goes on", () => {
    expect(clipAddress("1-a", yard, 130)).toBe("/files/1-a/clip-110-130-yard.mp4");
    expect(playOf(yard, null)).toBe(130);
    expect(playOf({ ...yard, until: null }, 200)).toBe(200);
    expect(playOf({ ...yard, until: null }, null)).toBeGreaterThan(1_700_000_000);
  });
});

