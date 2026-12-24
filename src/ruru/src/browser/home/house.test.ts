import { describe, expect, it } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type RuruStatus, type Settings } from "../../app/api";
import type { Release } from "../health";
import { houseOf, wrongIn } from "./house";
import { rowsIn } from "./rows";

const settings: Settings = { frigateUrl: "http://f", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const info = { name: "Ruru", version: "1.2.3", securityAgent: true };
const agent = { enabled: true, running: true, connected: true, analysis: true, message: null };
const wall = { reported: true, cameras: 6, shown: true, streams: true, problems: [], recovered: [] };
const good: RuruStatus = { version: "1.2.3", up: 50_400, wall, homeAssistant: true, agent, house: null };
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

  it("puts the alarm and the doors first, and keeps what is wrong or new beside them", () => {
    const door = (name: string, open: boolean | null) => ({ name, open, since: 0 });
    const on = (state: string, doors: ReturnType<typeof door>[], more: Partial<RuruStatus> = {}, release?: Release) =>
      house({ ...good, house: { alarm: { state, since: new Date(1970, 0, 1, 8, 5).getTime() / 1000 }, doors }, ...more }, release).tiles.map(({ value, about }) => [value, about]);
    const playing = ["All playing", "6 cameras"];
    expect(on("disarmed", [door("Back door", false)])).toEqual([["Alarm off", "Since 08:05"], ["All closed", "Back door"], playing]);
    expect(on("armed_night", [door("Back door", true), door("Gate", null)])[1]).toEqual(["1 open", "Back door"]);
    expect(on("armed_custom_bypass", [door("Back door", null), door("Gate", null)]).slice(0, 2)).toEqual([["Armed", "Since 08:05"], ["2 not known", "Of 2 doors"]]);
    expect(on("triggered", []).map(([value]) => value)).toEqual(["Alarm went off", "All playing", "Watching"]);
    expect(on("disarmed", [door("Gate", false)], {}, { ...upToDate, version: "2.0.0" })[2][0]).toBe("2.0.0 is ready");
    expect(on("disarmed", [door("Gate", false)], { agent: { ...agent, running: false } })[2][0]).toBe("Not working");
  });

  it("knows when something is wrong, and that a stopped wall is not", () => {
    const wrong = (status: RuruStatus | null) => wrongIn(house(status));
    expect(wrong(good)).toBe(false);
    expect(wrong(null)).toBe(false);
    expect(wrong({ ...good, homeAssistant: false })).toBe(true);
    expect(wrong({ ...good, wall: { ...wall, problems: ["gate"] } })).toBe(true);
    expect(wrong({ ...good, wall: { ...wall, streams: false, problems: ["gate"] } })).toBe(false);
  });
});

describe("a door left open", () => {
  const doors = (state: string, ...open: (boolean | null)[]) =>
    house({ ...good, house: { alarm: { state, since: 0 }, doors: open.map((one, index) => ({ name: `Door ${index + 1}`, open: one, since: 0 })) } });

  it("is a problem only while the alarm is on", () => {
    expect(doors("armed_away", true, false).problems).toMatchObject([{ name: "Door 1", value: "Open while the alarm is on" }]);
    expect(doors("armed_night", true, true).problems).toMatchObject([{ name: "2 doors" }]);
    expect(doors("disarmed", true).problems).toEqual([]);
    expect(doors("armed_away", false, null).problems).toEqual([]);
  });

  it("is told in a few words for a phone", () => {
    expect(doors("armed_away", true, false).brief).toBe("Armed, away");
    expect(doors("disarmed", false, false).brief).toBe("Alarm off, doors closed");
    expect(doors("disarmed", true, false).brief).toBe("Alarm off, Door 1 open");
    expect(doors("disarmed", false, null).brief).toBe("Alarm off");
    expect(house(good).brief).toBe("");
  });
});

describe("the rows that fit beside the incident", () => {
  it("shows as many as there is room for, and lets few of them grow a little", () => {
    expect(rowsIn(300, 12, 92)).toEqual({ rows: 3, tall: null });
    expect(rowsIn(0, 12, 92)).toEqual({ rows: 1, tall: null });
    expect(rowsIn(600, 2, 92)).toEqual({ rows: 2, tall: 103 });
  });
});
