import { describe, expect, it } from "vitest";
import { incidentDetail } from "../../test/incidents";
import { NOT_KNOWN, stopsOf, tellIncident } from "./model";
import { busy, look, picture, report, said, seen, START } from "../../test/activity";

const NOW = START + 5000;
const tell = (detail: ReturnType<typeof incidentDetail>, now = NOW) => tellIncident(detail, detail, now);
const alarm = (sensors: { name: string; at: number }[] | null) => ({ kind: "alarm" as const, camera: null, mode: "away" as const, sensors });
const link = (story: ReturnType<typeof tell>, key: string) => story.links.find((one) => one.key === key);

describe("what started it", () => {
  const with_ = (sensors: { name: string; at: number }[] | null) => tell(busy(1, 1, { startedBy: alarm(sensors), alarms: [{ at: START, sensors }] } as never)).sources.map(({ name }) => name);

  it("names one sensor, or each of several once", () => {
    expect(with_([{ name: "Gate beam", at: START }])).toEqual(["Gate beam"]);
    expect(with_([{ name: "Gate beam", at: START }, { name: "Kitchen motion", at: START + 2 }, { name: "Gate beam", at: START + 4 }])).toEqual(["Gate beam", "Kitchen motion"]);
  });

  it("does not tell the same sensor of the same second twice", () => {
    const beam = { name: "Gate beam", at: START };
    const story = tell(busy(1, 1, { startedBy: alarm([beam, { name: "Kitchen motion", at: START }]), alarms: [{ at: START, sensors: [beam] }] } as never));
    expect(story.sources.map(({ name }) => name)).toEqual(["Gate beam", "Kitchen motion"]);
  });

  it("says a sensor is not known, and names none to someone who may not see them", () => {
    expect(with_([])).toEqual([NOT_KNOWN]);
    expect(with_(null)).toEqual(["Alarm"]);
  });

  it("takes a camera's first event as the start, only when it is near it", () => {
    const detail = incidentDetail({ started: START, ended: START + 60, events: [seen("front_door", START, START + 9, "Person")] });
    expect(tell(detail).sources[0]).toMatchObject({ kind: "camera", name: "Front door", about: expect.stringMatching(/^Saw: person/) });
    const later = incidentDetail({ started: START, ended: START + 60, events: [seen("front_door", START + 30, START + 40, "Person")] });
    expect(tell(later).sources[0].about).toMatch(/^Started it/);
  });

  it("does not guess a camera that is not known", () => {
    const detail = incidentDetail({ cameras: [], startedBy: { kind: "camera", camera: null, mode: null, sensors: [] } });
    expect(tell(detail).sources[0].name).toBe("Camera not known");
  });

  it("says what was asked, and when that is recorded", () => {
    const asked = (events: ReturnType<typeof seen>[]) => tell(incidentDetail({ started: START, startedBy: { kind: "request", camera: null, mode: null, sensors: [] }, events })).sources[0];
    expect(asked([seen("", START - 2, null, "Request: Who was at the gate?")])).toMatchObject({ name: "Who was at the gate?", at: START - 2 });
    expect(asked([])).toMatchObject({ name: "Request", at: null, about: "Asked Ruru to look" });
    expect(tell(incidentDetail({ startedBy: { kind: "recent", camera: null, mode: null, sensors: [] } })).sources[0]).toMatchObject({ name: "Recent events", at: null });
  });

  it("adds an alarm that came later, at its own time", () => {
    const story = tell(incidentDetail({ started: START, ended: START + 60, alarms: [{ at: START + 24, sensors: [{ name: "Gate beam", at: START + 24 }] }] as never, events: [seen("front_door", START, START + 50)] }));
    expect(story.sources.map(({ name, later }) => [name, later])).toEqual([["Front door", false], ["Gate beam", true]]);
    expect(story.map.toTime(story.sources[1].lit)).toBeCloseTo(START + 24);
  });
});

describe("the cameras", () => {
  it("has a lane for each, in the order they saw something", () => {
    const story = tell(busy(10, 4));
    expect(story.tracks).toHaveLength(10);
    expect(story.tracks.map(({ lit }) => lit[0])).toEqual([...story.tracks.map(({ lit }) => lit[0])].sort((a, b) => a - b));
    expect(story.tracks.flatMap(({ shots }) => shots)).toHaveLength(40);
  });

  it("sends no light to a camera that recorded nothing, and says so", () => {
    const story = tell(incidentDetail({ started: START, ended: START + 60, cameras: ["front_door", "driveway"], events: [seen("front_door", START, START + 9)] }));
    const idle = story.tracks.find(({ id }) => id === "driveway");
    expect(idle).toMatchObject({ about: "Nothing recorded", lit: [], end: 0 });
    expect(link(story, "hub>camera:driveway")).toMatchObject({ dashed: true, lit: [], pulses: [] });
  });

  it("says nothing of a camera while the incident is still being read", () => {
    const item = busy(2, 0);
    expect(tellIncident(item, null, NOW).tracks.map(({ about }) => about)).toEqual(["", ""]);
  });

  it("sends no light for what a camera saw before the incident", () => {
    const story = tell(incidentDetail({ started: START, ended: START + 60, events: [seen("front_door", START - 20, START - 5), seen("front_door", START + 10, START + 20)] }));
    expect(link(story, "hub>camera:front_door")?.pulses).toHaveLength(1);
  });

  it("does not invent an end", () => {
    const over = tell(incidentDetail({ started: START, ended: START + 60, events: [seen("front_door", START, null)] }));
    expect(over.tracks[0]).toMatchObject({ about: "Person, end not recorded", open: false });
    expect(over.tracks[0].seen[0].from).toBe(over.tracks[0].seen[0].to);
    const going = tell(incidentDetail({ started: START, ended: null, events: [seen("front_door", START, null)] }), START + 30);
    expect(going.live).toBe(true);
    expect(going.tracks[0]).toMatchObject({ about: "Person, still there", open: true });
    expect(going.map.toTime(going.tracks[0].seen[0].to)).toBeCloseTo(START + 30);
  });

  it("tells how often and what, when there was more", () => {
    const about = (...events: ReturnType<typeof seen>[]) => tell(incidentDetail({ started: START, ended: START + 60, events })).tracks[0].about;
    expect(about(seen("front_door", START, START + 5), seen("front_door", START + 9, START + 12))).toBe("Person × 2");
    expect(about(seen("front_door", START, START + 5), seen("front_door", START + 9, START + 12, "Car"))).toBe("Person, Car");
  });
});

describe("the AI, the report and the answer", () => {
  it("draws a camera to the AI only when a look used its picture, from that picture on", () => {
    const one = picture("front_door", START + 5);
    const two = picture("driveway", START + 6);
    const story = tell(incidentDetail({ started: START, ended: START + 60, cameras: ["front_door", "driveway"], pictures: [one, two], assessments: [look(START + 20, "low", one.token)] }));
    expect(link(story, "camera:front_door>ai")?.origin).toBeCloseTo(story.map.toPlay(START + 5));
    expect(link(story, "camera:driveway>ai")).toBeUndefined();
    expect(story.looks).toHaveLength(1);
  });

  it("draws a camera to the report only when the report cites it", () => {
    const one = picture("front_door", START + 5);
    const two = picture("driveway", START + 6);
    const events = [seen("garage", START + 2, START + 8)];
    const story = tell(
      incidentDetail({
        started: START,
        ended: START + 60,
        cameras: ["front_door", "driveway", "garage"],
        pictures: [one, two],
        events,
        report: report({ summary: [said("Waits.", one.token)], diagram: { steps: [{ at: START + 8, text: "Leaves", cites: [{ event: 0 }] }, { at: START + 4, text: "Comes", cites: [] }] } as never }),
      }),
    );
    expect(link(story, "camera:front_door>report")).toMatchObject({ dashed: true, style: "still" });
    expect(link(story, "camera:garage>report")).toBeDefined();
    expect(link(story, "camera:driveway>report")).toBeUndefined();
    expect(story.report?.steps.map(({ text }) => text)).toEqual(["Comes", "Leaves"]);
  });

  it("lights an answer at its time, and only shows one with no time", () => {
    const answered = tell(busy(1, 1));
    expect(answered.answer).toMatchObject({ verdict: "dismissed", at: START + 320 });
    expect(link(answered, "hub>answer")?.pulses).toHaveLength(1);
    const unknown = tell(busy(1, 1, { responses: [] }));
    expect(unknown.answer).toEqual({ verdict: "dismissed", at: null, lit: null });
    expect(link(unknown, "hub>answer")?.pulses).toEqual([]);
    const none = tell(busy(1, 1, { response: null, responses: [] }));
    expect(none.answer).toBeNull();
    expect(link(none, "hub>answer")).toMatchObject({ dashed: true, lit: [] });
  });

  it("has no line to a report that is not there", () => {
    const story = tell(busy(2, 1, { report: null, assessments: [] }));
    expect(story.report).toBeNull();
    expect(story.links.filter(({ to, from }) => to === "report" || to === "ai" || from === "ai")).toEqual([]);
  });
});

describe("stepping", () => {
  it("stops once at things of the same moment, in order", () => {
    expect(stopsOf([{ play: 3, key: "b" }, { play: 1, key: "a" }, { play: 1.01, key: "c" }]).map(({ key }) => key)).toEqual(["a", "b"]);
    const { stops } = tell(busy(3, 3));
    expect(stops.map(({ play }) => play)).toEqual([...stops.map(({ play }) => play)].sort((a, b) => a - b));
  });
});
