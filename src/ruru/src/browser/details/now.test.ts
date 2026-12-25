import { describe, expect, it } from "vitest";
import { drawn, gate, started } from "../../test/detailsScene";
import type { Place } from "../incidents/place";
import { eventNow, stepNow } from "./now";

const place = (more: Partial<Place>) => ({ item: gate, clip: null, time: null, shot: null, ...more }) as Place;
const on = (camera: string) => ({ camera, at: started, token: null });

describe("the event shown", () => {
  it("is the one of that camera whose time it is", () => {
    expect(eventNow(gate, place({ time: started + 120, shot: on("driveway") }))).toBe(1);
    expect(eventNow(gate, place({ time: started + 60, shot: on("front_gate") }))).toBe(2);
    expect(eventNow(gate, place({ time: started + 200, shot: on("driveway") }))).toBe(-1);
  });

  it("is the one the footage is at", () => {
    const at = (time: number, camera: string) => place({ time: started, shot: on("driveway"), footage: { start: null, now: { at: time, camera } } });
    expect(eventNow(gate, at(started + 60, "front_gate"))).toBe(2);
    expect(eventNow(gate, place({ time: started + 60, shot: on("front_gate"), footage: { start: null, now: null } }))).toBe(-1);
    expect(stepNow({ ...gate, report: drawn }, at(started + 60, "front_gate"))).toBe(2);
  });

  it("is the clip that plays", () => expect(eventNow(gate, place({ time: started, clip: 1 }))).toBe(1));

  it("is none for another incident, or without a time", () => {
    expect(eventNow(gate, place({ item: { ...gate, id: "1-ab" }, time: started }))).toBe(-1);
    expect(eventNow(gate, place({}))).toBe(-1);
  });

  it("goes on while the incident does", () => {
    const events = [{ at: started, until: null, camera: "yard", what: "Person" }];
    expect(eventNow({ ...gate, ended: null, events }, place({ time: started + 9000, shot: on("yard") }))).toBe(0);
  });
});

describe("the step shown", () => {
  const detail = { ...gate, report: drawn };
  it("follows the moment", () => {
    expect(stepNow(detail, place({ time: started + 60 }))).toBe(2);
    expect(stepNow(detail, place({}))).toBe(-1);
    expect(stepNow(gate, place({ time: started }))).toBe(-1);
  });
});
