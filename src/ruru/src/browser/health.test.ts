import { describe, expect, it } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type RuruStatus, type Settings } from "../app/api";
import { camerasOnWall, statusRows, uptime, type Release } from "./health";

const settings: Settings = { frigateUrl: "http://f", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const info = { name: "Ruru", version: "1.2.3", securityAgent: true };
const now = new Date(2026, 0, 21, 12).getTime() / 1000;
const agent = { enabled: true, running: true, connected: true, analysis: true, message: null };
const wall = { reported: true, cameras: 2, shown: true, streams: true, problems: [], recovered: [] };
const good: RuruStatus = { version: "1.2.3", up: 50_400, wall, homeAssistant: true, agent };
const upToDate: Release = { channel: "stable", installed: "1.2.3", at: 0, version: null };

const rows = (status: Partial<RuruStatus>, release: Release | null = upToDate, reachable = true, changed: Partial<Settings> = {}) =>
  statusRows({ ...good, ...status }, { ...settings, ...changed }, info, reachable, release, now).map(({ name, value, problem }) => `${problem ? "! " : ""}${name}: ${value}`);

describe("the status", () => {
  it("has a line for each part", () => {
    expect(rows({})).toEqual(["Wall: Up 14 hours", "Security agent: Watching", "Home Assistant: Connected", "Ruru 1.2.3: Up to date"]);
    expect(rows({ agent: null, homeAssistant: null })).toEqual(["Wall: Up 14 hours", "Home Assistant: Off", "Ruru 1.2.3: Up to date"]);
  });

  it("names cameras that don't play, and those that did again today", () => {
    const recovered = [
      { camera: "garage", at: [now - 86_000, now - 60, now - 30] },
      { camera: "front_gate", at: [now - 60] },
      { camera: "yard", at: [now - 60] },
      { camera: "pool", at: [now - 86_000] },
    ];
    const troubled = { ...wall, problems: ["yard"], recovered };
    expect(rows({ wall: troubled }).slice(2, 5)).toEqual(["! Yard camera: Not playing", "Garage camera: Reconnected 2 times today", "Front gate camera: Reconnected once today"]);
    // Nothing plays, so nothing is known to be wrong.
    expect(rows({ wall: { ...troubled, streams: false } })).not.toContain("! Yard camera: Not playing");
  });

  it("says what the wall is doing", () => {
    const first = (change: object) => rows({ wall: { ...wall, ...change } })[0];
    expect(first({ streams: false })).toBe("Wall: Streams stopped");
    expect(first({ shown: false })).toBe("Wall: Window hidden");
    expect(first({ reported: false })).toBe("Wall: Waiting for cameras");
    expect(rows({}, upToDate, false)[0]).toBe("! Frigate: Can’t connect");
    expect(rows({}, upToDate, true, { frigateUrl: null })[0]).toBe("! Frigate: Not set up");
  });

  it("says what is wrong with the agent and the broker", () => {
    const line = (change: object) => rows({ agent: { ...agent, ...change } })[1];
    expect(line({ enabled: false, message: "Off" })).toBe("Security agent: Off");
    expect(line({ message: "Gotify did not answer." })).toBe("! Security agent: Gotify did not answer.");
    expect(line({ running: false })).toBe("! Security agent: Not running");
    expect(line({ connected: false })).toBe("! Security agent: Not connected to the broker");
    expect(line({ analysis: false })).toBe("Security agent: On, but not starting on alerts");
    expect(rows({ homeAssistant: false })).toContain("! Home Assistant: Not connected");
  });

  it("says whether there is an update", () => {
    const last = (release: Release | null) => rows({}, release).pop();
    expect(last(null)).toBe("Ruru 1.2.3: Checking for updates…");
    expect(last({ ...upToDate, version: "2.0.0" })).toBe("Ruru 1.2.3: 2.0.0 is ready to install");
    expect(last({ ...upToDate, version: undefined })).toBe("Ruru 1.2.3: Couldn’t check for updates");
  });

  it("tells how long and how many", () => {
    expect([30, 60, 3600, 47 * 3600, 72 * 3600].map(uptime)).toEqual(["Just started", "Up 1 minute", "Up 1 hour", "Up 47 hours", "Up 3 days"]);
    expect(camerasOnWall(good)).toBe("2 cameras on the wall");
    expect(camerasOnWall({ ...good, wall: { ...wall, reported: false } })).toBe("The wall has no cameras yet");
    expect(camerasOnWall({ ...good, wall: { ...wall, streams: false } })).toMatch(/streams are stopped/);
    expect(camerasOnWall({ ...good, wall: { ...wall, shown: false } })).toMatch(/window is hidden/);
  });
});
