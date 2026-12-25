import { describe, expect, it } from "vitest";
import { incidentItem } from "../test/incidents";
import { whole } from "../ui/names";
import { causeOf, namesIn, rang, sensorWords } from "./cause";

const sensorNames = (sensors: Parameters<typeof sensorWords>[0]) => {
  const words = sensorWords(sensors);
  return words && whole(words);
};

const sensor = (name: string, at = 1000) => ({ name, at });

describe("what started an incident", () => {
  it("names one or two sensors, and counts the rest", () => {
    expect(sensorNames([sensor("Gate beam")])).toBe("Gate beam");
    expect(sensorNames([sensor("Gate beam"), sensor("Gate beam"), sensor("Shed")])).toBe("Gate beam and Shed");
    expect(sensorNames([sensor("Gate beam"), sensor("Shed"), sensor("Garage")])).toBe("Gate beam and 2 more");
    expect(sensorNames([])).toBe("Sensor not known");
    expect(sensorNames(null)).toBeNull();
  });

  it("is the alarm, without its sensor when that is not shared", () => {
    const alarm = { kind: "alarm" as const, camera: null, mode: "night" as const };
    expect(causeOf(incidentItem({ startedBy: { ...alarm, sensors: [sensor("Gate beam")] } }))).toEqual({ alarm: true, icon: "siren", words: { names: ["Gate beam"] }, later: [] });
    expect(causeOf(incidentItem({ startedBy: { ...alarm, sensors: null } })).words.names).toEqual(["Alarm"]);
  });

  it("is the camera when no alarm went off", () => {
    expect(causeOf(incidentItem({ startedBy: { kind: "camera", camera: "side_path", mode: null, sensors: [] } }))).toMatchObject({ alarm: false, words: { names: ["Side path"] } });
    expect(causeOf(incidentItem({ startedBy: { kind: "request", camera: null, mode: null, sensors: [] }, cameras: ["front_door"] })).words.names).toEqual(["Front door"]);
    expect(causeOf(incidentItem({ startedBy: { kind: "recent", camera: null, mode: null, sensors: [] } })).words.names).toEqual(["Recent events"]);
    expect(causeOf(incidentItem({ startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, cameras: [] })).words.names).toEqual(["No camera"]);
  });

  it("is what Home Assistant asked, and an alarm when it says so", () => {
    const asked = (what: string) => incidentItem({ startedBy: { kind: "request", camera: null, mode: null, sensors: [], what } });
    expect(causeOf(asked("Alarm triggered: gate"))).toMatchObject({ alarm: true, icon: "siren", words: { names: ["Alarm triggered: gate"] } });
    expect(causeOf(asked("Gate left open"))).toMatchObject({ alarm: false, icon: "home", words: { names: ["Gate left open"] } });
    expect([rang(asked("Alarm triggered: gate")), rang(asked("Gate left open"))]).toEqual([true, false]);
    const seen = incidentItem({ startedBy: { kind: "camera", camera: "side_path", mode: null, sensors: [], what: "Dog, Person" } });
    expect(causeOf(seen).saw).toBe("dog and person");
  });

  it("says when an alarm came later, and never the opening one twice", () => {
    const opening = { at: 1000, mode: null, sensors: [sensor("Gate beam")] };
    const item = incidentItem({
      started: 1000,
      startedBy: { kind: "alarm", camera: null, mode: null, sensors: [sensor("Gate beam")] },
      alarms: [{ at: 1240, mode: null, sensors: [] }, opening, { at: 1024, mode: null, sensors: [sensor("Shed")] }],
    });
    expect(causeOf(item).later.map(whole)).toEqual(["Alarm 24 s later: Shed", "Alarm 4 min later: Sensor not known"]);
    expect(causeOf({ ...item, alarms: [{ at: 1024, mode: null, sensors: null }] }).later.map(whole)).toEqual(["Alarm 24 s later"]);
    expect(namesIn([item])).toEqual(["Front door", "Gate beam", "Shed"]);
  });

  it("counts as an alarm when one joined an incident a camera started", () => {
    const seen = incidentItem({ startedBy: { kind: "camera", camera: "side_path", mode: null, sensors: [] } });
    expect(rang(seen)).toBe(false);
    expect(rang({ ...seen, alarms: [{ at: seen.started, mode: null, sensors: null }] })).toBe(true);
  });
});
