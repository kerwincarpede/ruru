import { describe, expect, it } from "vitest";
import type { IncidentDetail, IncidentEvent } from "../app/api";
import { eventOf, FOLD, lane, makeScale, nearest, stops, ticks, untilOf } from "./lanes";

const event = (at: number, until: number | null, camera = "yard", what = "Alert: Person"): IncidentEvent => ({ at, until, camera, what });
const picture = (at: number, camera = "yard") => ({ token: `${camera}-${at}`, camera, at });
const incident = (more: Partial<IncidentDetail>): IncidentDetail => ({ id: "1-a", title: "", started: 1000, ended: 1100, recent: false, cameras: ["yard"], threat: null, picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], pictures: [], events: [event(1000, 1060)], assessments: [], responses: [], report: null, ...more });

describe("the scale", () => {
  it("goes from the first thing to the last, and back", () => {
    const scale = makeScale(incident({ pictures: [picture(990)] }), 5000, 1100, true);
    expect([scale.from, scale.to]).toEqual([990, 1100]);
    expect(scale.x(1045)).toBeCloseTo(550);
    expect(scale.at(550)).toBeCloseTo(1045);
    expect(scale.at(-50)).toBe(990);
    expect(scale.x(9000)).toBe(1100);
  });

  it("leaves an open one room that grows in steps, so the lanes stay still", () => {
    const to = (now: number) => makeScale(incident({ ended: null }), now, 1000, true).to;
    expect([to(1005), to(1011), to(1013), to(1100)]).toEqual([1020, 1020, 1040, 1120]);
  });

  it("folds long quiet stretches, unless asked not to", () => {
    const long = incident({ ended: 9000, events: [event(1000, 1060), event(5000, 5060)] });
    const { stretches, width } = makeScale(long, 0, 1000, true);
    expect(stretches.map(({ quiet }) => quiet)).toEqual([false, true, false, true]);
    expect(stretches.filter(({ quiet }) => quiet).every((stretch) => stretch.width === FOLD)).toBe(true);
    expect(width).toBeCloseTo(1000);
    expect(makeScale(long, 0, 1000, false).stretches).toHaveLength(1);
  });

  it("writes the time only where there is room", () => {
    const scale = makeScale(incident({}), 0, 1000, true);
    const found = ticks(scale);
    expect(found[0]).toMatchObject({ at: 1000 });
    expect(found.every(({ x }, index) => index === 0 || x - found[index - 1].x >= 86)).toBe(true);
    expect(found[found.length - 1].x).toBeLessThanOrEqual(1000 - 66);
  });
});

describe("a camera's lane", () => {
  it("gives events at the same time a line each", () => {
    const { lines, bars } = lane(incident({ events: [event(1000, 1060), event(1030, 1050), event(1060, 1090), event(1000, null, "")] }), "yard", makeScale(incident({}), 0, 1000, true), 1100);
    expect(lines).toBe(2);
    expect(bars.map(({ line }) => line)).toEqual([0, 1, 0]);
  });

  it("puts the words of a short event beside it, or leaves them out", () => {
    const some = incident({ events: [event(1000, 1003), event(1004, 1006), event(1030, 1033)] });
    const { bars } = lane(some, "yard", makeScale(some, 0, 1000, true), 1100);
    expect(bars.map(({ thin, words }) => [thin, words])).toEqual([[true, false], [true, true], [true, true]]);
  });

  it("keeps the words of one that goes on clear of Now", () => {
    const some = incident({ ended: null, events: [event(1000, null)] });
    const { bars } = lane(some, "yard", makeScale(some, 1001, 1000, true), 1001);
    expect(bars[0].going).toBe(true);
    expect(bars[0].after).toBeGreaterThan(bars[0].width + 30);
  });

  it("marks pictures that are too close to show", () => {
    const some = incident({ pictures: [picture(1010), picture(1011), picture(1050)] });
    const { shots } = lane(some, "yard", makeScale(some, 0, 1000, true), 1100);
    expect(shots.map(({ mark }) => mark)).toEqual([true, false, false]);
    expect(shots[1].width).toBe(76);
  });
});

describe("moments", () => {
  const events = [event(1000, null, ""), event(1010, null), event(1020, 1030, "gate")];

  it("ends an event that goes on now, and a request at once", () => {
    expect(events.map((item) => untilOf(item, 1200))).toEqual([1000, 1200, 1030]);
  });

  it("stops at every picture and event, in order", () => {
    expect(stops(incident({ events, pictures: [picture(1015)] })).map((stop) => ("picture" in stop ? stop.picture : stop.event))).toEqual([0, 1, "yard-1015", 2]);
  });

  it("finds the nearest picture, on the camera when it has one", () => {
    const pictures = [picture(1000), picture(1050, "gate"), picture(1090)];
    expect(nearest(pictures, 1049, "yard")?.at).toBe(1090);
    expect(nearest(pictures, 1049, "none")?.at).toBe(1050);
    expect(nearest([], 1049, null)).toBeUndefined();
  });

  it("gives a picture to an event on its own camera only", () => {
    expect(eventOf(events, picture(1015))).toBe(1);
    expect(eventOf(events, picture(1015, "garage"))).toBeNull();
  });
});
