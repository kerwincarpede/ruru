import { describe, expect, it } from "vitest";
import { incidentDetail } from "../../test/incidents";
import { currentAt, tellDay } from "./day";
import type { IncidentDetail } from "../../app/api";
import { busy, HOUR, look, picture, seen, START } from "../../test/activity";

const NOW = START + 10 * HOUR;
const tell = (...details: IncidentDetail[]) => {
  const story = tellDay(details, (id) => details.find((one) => one.id === id) ?? null, NOW);
  if (!story) throw new Error("There is a day.");
  return story;
};
const one = (id: string, at: number, more: Partial<IncidentDetail> = {}) => {
  const shot = picture("front_door", at + 4);
  return incidentDetail({ id, started: at, ended: at + 60, threat: "none", pictures: [shot], events: [seen("front_door", at, at + 9)], assessments: [look(at + 20, "none", shot.token)], ...more });
};

describe("a whole day", () => {
  it("is nothing without incidents", () => {
    expect(tellDay([], () => null, NOW)).toBeNull();
  });

  it("counts each thing once for each incident, oldest first", () => {
    const story = tell(one("b", START + HOUR), one("a", START), one("c", START + 3 * HOUR));
    expect(story.incidents.map(({ item }) => item.id)).toEqual(["a", "b", "c"]);
    expect(story.cameras.map(({ name, lit }) => [name, lit.length])).toEqual([["Front door", 3]]);
    expect(story.threats[0]).toMatchObject({ threat: "none", kind: "threat" });
    expect(story.answers[0].verdict).toBeNull();
  });

  it("shows only the cameras that saw something", () => {
    const quiet = one("a", START, { cameras: ["front_door", "driveway"] });
    expect(tell(quiet).cameras.map(({ name }) => name)).toEqual(["Front door"]);
    const unread = tellDay([quiet], () => null, NOW);
    expect(unread?.cameras).toHaveLength(2);
  });

  it("joins the start to what came of it when no camera saw anything", () => {
    const story = tell(one("a", START, { pictures: [], events: [], assessments: [], moments: [], threat: null }));
    expect(story.cameras).toEqual([]);
    expect(story.links.find(({ to }) => to === "threat:null")).toMatchObject({ dashed: true, pulses: [] });
  });

  it("draws everything at its own time", () => {
    const story = tell(one("a", START), one("b", START + 4 * HOUR));
    const [first, second] = story.incidents;
    expect(story.map.toTime(first.opened)).toBeCloseTo(START);
    expect(story.map.toTime(first.looked as number)).toBeCloseTo(START + 20);
    expect(story.map.toTime(second.opened)).toBeCloseTo(START + 4 * HOUR);
    expect(story.map.folds).toHaveLength(1);
  });

  it("tells apart incidents of the same second", () => {
    const story = tell(one("a", START), one("b", START, { startedBy: { kind: "alarm", camera: null, mode: "away", sensors: [] } }));
    expect(story.sources.map(({ name }) => name)).toEqual(["Sensor not known", "Front door"]);
    expect(story.incidents[0].opened).not.toBe(story.incidents[1].opened);
    expect(new Set(story.turns.map(({ incident }) => incident)).size).toBe(2);
  });

  it("sends light to a threat only from the look that found it", () => {
    const found = tell(one("a", START));
    expect(found.links.find(({ key }) => key === "ai>threat:none")?.pulses).toHaveLength(1);
    const changed = tell(one("a", START, { threat: "medium" }));
    expect(changed.links.find(({ key }) => key === "ai>threat:medium")?.pulses).toHaveLength(0);
  });

  it("skips the AI for an incident it did not look at", () => {
    const story = tell(one("a", START, { assessments: [], threat: null }));
    expect(story.links.some(({ from, to }) => from === "ai" || to === "ai")).toBe(false);
    expect(story.links.find(({ key }) => key === "camera:front_door>threat:null")).toMatchObject({ dashed: true });
  });

  it("shows an alarm that joined, and says it did", () => {
    const story = tell(one("a", START, { alarms: [{ at: START + 24, sensors: [{ name: "Gate beam", at: START + 24 }] }] as never }));
    expect(story.joined).toBe(true);
    expect(story.sources.map(({ name }) => name)).toEqual(["Gate beam", "Front door"]);
  });

  it("knows which incident is shown at any time", () => {
    const story = tell(one("a", START), one("b", START + HOUR));
    expect(currentAt(story, 0)).toBeNull();
    expect(currentAt(story, story.incidents[0].settled)).toBe(0);
    expect(currentAt(story, story.map.total)).toBe(1);
  });

  it("answers at the time of the answer", () => {
    const story = tell(busy(2, 2));
    expect(story.map.toTime(story.incidents[0].answered)).toBeCloseTo(START + 320);
    expect(story.answers.map(({ verdict }) => verdict)).toEqual(["dismissed"]);
  });

  it("goes on to now for one that is still going on", () => {
    const story = tellDay([one("a", NOW - 600, { ended: null })], () => null, NOW);
    expect(story?.map.last).toBe(NOW);
  });
});
