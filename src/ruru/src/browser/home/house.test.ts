import { describe, expect, it } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type RuruStatus, type Settings } from "../../app/api";
import type { Release } from "../health";
import { houseOf, wrongIn } from "./house";
import { rowsIn } from "./rows";

const settings: Settings = { frigateUrl: "http://f", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const info = { name: "Ruru", version: "1.2.3", securityAgent: true };
const agent = { enabled: true, running: true, connected: true, analysis: true, message: null };
const wall = { reported: true, cameras: 6, shown: true, streams: true, problems: [], recovered: [] };
const good: RuruStatus = { version: "1.2.3", up: 50_400, wall, homeAssistant: true, agent };
const upToDate: Release = { channel: "stable", installed: "1.2.3", at: 0, version: null };

const house = (status: RuruStatus | null, release: Release | null = upToDate, known = info) => houseOf(status, settings, known, true, release, 0);
const tile = (status: RuruStatus | null, index: number, release?: Release | null, known = info) => {
  const { value, about, wrong = false } = house(status, release, known).tiles[index];
  return [value, about, wrong];
};

describe("the state of the house", () => {
  it("counts the cameras that play", () => {
    const on = (more: Partial<RuruStatus["wall"]>) => tile({ ...good, wall: { ...wall, ...more } }, 0);
    expect(on({})).toEqual(["All playing", "6 cameras", false]);
    expect(on({ cameras: 1 })).toEqual(["All playing", "1 camera", false]);
    expect(on({ cameras: 0 })).toEqual(["None on the wall", "0 cameras", false]);
    expect(on({ problems: ["gate", "yard"] })).toEqual(["2 not playing", "Of 6 cameras", true]);
    expect(on({ reported: false })).toEqual(["No picture yet", "The wall has no cameras yet", false]);
    expect(on({ streams: false })).toEqual(["Not showing", "The wall’s streams are stopped", false]);
    expect(on({ shown: false })).toEqual(["Not showing", "Ruru’s window is hidden", false]);
    expect(tile(null, 0)).toEqual(["Checking", "Cameras", false]);
  });

  it("says whether the security agent watches, or Home Assistant is there without it", () => {
    const on = (more: Partial<typeof agent> | { message: string }) => tile({ ...good, agent: { ...agent, ...more } }, 1);
    expect(on({})).toEqual(["Watching", "Security agent", false]);
    expect(on({ analysis: false })).toEqual(["On", "Not starting on alerts", false]);
    expect(on({ enabled: false })).toEqual(["Off", "Security agent", true]);
    expect(on({ connected: false })).toEqual(["Not working", "Security agent", true]);
    expect(on({ message: "Broken" })).toEqual(["Not working", "Security agent", true]);
    expect(tile(null, 1)[0]).toBe("Checking");
    const alone = { ...info, securityAgent: false };
    const connected = (homeAssistant: boolean | null) => tile({ ...good, agent: null, homeAssistant }, 1, upToDate, alone);
    expect([true, false, null].map(connected)).toEqual([["Connected", "Home Assistant", false], ["Not connected", "Home Assistant", true], ["Off", "Home Assistant", false]]);
    expect(tile(null, 1, upToDate, alone)[0]).toBe("Checking");
  });

  it("says whether there is an update", () => {
    expect(tile(good, 2)).toEqual(["Up to date", "Ruru 1.2.3", false]);
    expect(tile(good, 2, { ...upToDate, version: "2.0.0" })[0]).toBe("2.0.0 is ready");
    expect(tile(good, 2, { ...upToDate, version: undefined })[0]).toBe("Update not checked");
    expect(tile(good, 2, null)[0]).toBe("Checking");
  });

  it("knows when something is wrong, and that a stopped wall is not", () => {
    const wrong = (status: RuruStatus | null) => wrongIn(status, house(status));
    expect(wrong(good)).toBe(false);
    expect(wrong(null)).toBe(false);
    expect(wrong({ ...good, homeAssistant: false })).toBe(true);
    expect(wrong({ ...good, wall: { ...wall, problems: ["gate"] } })).toBe(true);
    expect(wrong({ ...good, wall: { ...wall, streams: false, problems: ["gate"] } })).toBe(false);
  });
});

describe("the rows that fit beside the incident", () => {
  it("shows as many as there is room for, and lets few of them grow a little", () => {
    expect(rowsIn(300, 12, 92)).toEqual({ rows: 3, tall: null });
    expect(rowsIn(0, 12, 92)).toEqual({ rows: 1, tall: null });
    expect(rowsIn(600, 2, 92)).toEqual({ rows: 2, tall: 103 });
  });
});
