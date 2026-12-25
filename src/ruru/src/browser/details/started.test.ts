import { describe, expect, it } from "vitest";
import { exactClock } from "../../app/times";
import { incidentItem } from "../../test/incidents";
import { causesOf } from "./started";

const by = (sensors: { name: string; at: number }[] | null, mode: "away" | "home" | "vacation" | null = "away") => ({ kind: "alarm" as const, camera: null, mode, sensors });
const said = (more: Parameters<typeof incidentItem>[0]) => causesOf(incidentItem(more)).map(({ causes, mode }) => [...causes.map(({ name, line }) => `${name}: ${line}`), ...(mode ? [mode] : [])]);
const at = exactClock;

describe("what set off the alarm", () => {
  it("names each sensor once, with its own time", () => {
    expect(said({ startedBy: by([{ name: "Gate beam", at: 1000 }]) })).toEqual([[`Gate beam: Set off the alarm at ${at(1000)}`, "Armed away"]]);
    const twice = [{ name: "Gate beam", at: 1004 }, { name: "Side door", at: 1001 }, { name: "Gate beam", at: 1000 }];
    expect(said({ startedBy: by(twice, "vacation") })).toEqual([[`Gate beam: Set off the alarm at ${at(1000)}`, `Side door: Set off the alarm at ${at(1001)}`, "Armed vacation"]]);
  });

  it("claims nothing about a sensor that is not known or not shared", () => {
    expect(said({ startedBy: by([]) })).toEqual([[`Sensor not known: The alarm went off at ${at(1000)}`, "Armed away"]]);
    expect(said({ startedBy: by(null, null) })).toEqual([[`Alarm: Went off at ${at(1000)}`]]);
  });

  it("adds the alarms that came later, and says the mode once", () => {
    const alarms = [
      { at: 1000, mode: "away" as const, sensors: [{ name: "Gate beam", at: 1000 }] },
      { at: 1030, mode: "away" as const, sensors: [{ name: "Shed door", at: 1031 }] },
    ];
    expect(said({ startedBy: by([{ name: "Gate beam", at: 1000 }]), alarms })).toEqual([[`Gate beam: Set off the alarm at ${at(1000)}`], [`Shed door: Set off the alarm later, at ${at(1031)}`, "Armed away"]]);
  });

  it("starts with the camera when a camera started it and an alarm followed", () => {
    expect(said({ alarms: [{ at: 1020, mode: "home", sensors: [] }] })).toEqual([[`Front door: Started it at ${at(1000)}`], [`Sensor not known: The alarm went off later, at ${at(1020)}`, "Armed home"]]);
    expect(said({})).toEqual([[`Front door: Started it at ${at(1000)}`]]);
    expect(said({ startedBy: { kind: "camera", camera: "side_path", mode: null, sensors: [], what: "Person" } })).toEqual([[`Side path: Person, started it at ${at(1000)}`]]);
    expect(said({ startedBy: { kind: "request", camera: null, mode: null, sensors: [], what: "Gate left open" } })).toEqual([[`Gate left open: Home Assistant asked at ${at(1000)}`]]);
    expect(said({ startedBy: { kind: "recent", camera: null, mode: null, sensors: [] }, alarms: [{ at: 1020, mode: null, sensors: null }] })).toEqual([[`Alarm: Went off later, at ${at(1020)}`]]);
  });
});
