import { describe, expect, it } from "vitest";
import { arrangeIncident } from "./arrange";
import { arrangeDay } from "./arrangeDay";
import { tellDay, type DayStory } from "./day";
import { tellIncident } from "./model";
import { across, elbows, pointAt } from "./paths";
import { busy, room, START } from "../../test/activity";
import { atEdge, EDGE, sceneOfDay, sceneOfIncident, within } from "./scene";

const detail = busy(3, 2);
const story = tellIncident(detail, detail, START + 900);

describe("lines", () => {
  it("starts and ends where it should, and is as long as its way", () => {
    const line = across([0, 0], [100, 40]);
    expect(pointAt(line, 0)).toEqual([0, 0]);
    expect(pointAt(line, 1)).toEqual([100, 40]);
    expect(line.length).toBeGreaterThan(Math.hypot(100, 40));
  });

  it("goes round corners", () => {
    const line = elbows([[0, 0], [100, 0], [100, 50]], 10);
    expect(line.length).toBeLessThan(150);
    expect(pointAt(line, 1)).toEqual([100, 50]);
    expect(pointAt(elbows([[5, 5], [5, 5]]), 0.5)).toEqual([5, 5]);
  });
});

describe("what is painted for an incident", () => {
  it("has a line for each link, and changes only when something happens", () => {
    const scene = sceneOfIncident(story, arrangeIncident(story, room(1440, 732, "desk")));
    expect(scene.links.map(({ link }) => link.key).sort()).toEqual(story.links.map(({ key }) => key).sort());
    expect(scene.cuts).toEqual([...scene.cuts].sort((a, b) => a - b));
    expect(scene.cuts.length).toBeLessThan(60);
    expect(scene.glows.map(({ key }) => key)).toEqual(expect.arrayContaining(["hub", "ai", "answer", "source:0"]));
  });

  it("leaves what stays in place on a phone to the page", () => {
    const scene = sceneOfIncident(story, arrangeIncident(story, room(390, 600, "phone")));
    expect(scene.glows.map(({ key }) => key)).toEqual(story.tracks.map(({ key }) => key));
  });

  it("knows which cameras a step of the report cites", () => {
    const scene = sceneOfIncident(story, arrangeIncident(story, room(1440, 732, "desk")));
    expect(scene.cited[0].keys).toEqual(new Set(["camera:camera_1>report"]));
  });
});

describe("what is painted for a day", () => {
  it("lights only what is in view", () => {
    const day = tellDay([busy(10, 1)], () => busy(10, 1), START + 900) as DayStory;
    const plan = arrangeDay(day, room(1440, 400, "desk"));
    const top = sceneOfDay(day, plan).glows.map(({ key }) => key);
    const down = sceneOfDay(day, plan, { sources: 0, cameras: plan.cameras.rows.height * 5 }).glows.map(({ key }) => key);
    expect(top).toContain("camera:camera_1");
    expect(top).not.toContain("camera:camera_10");
    expect(down).not.toContain("camera:camera_1");
  });
});

describe("the edge of now", () => {
  it("is only there while an incident goes on", () => {
    expect(atEdge({ live: true, total: 10 }, 10 - EDGE)).toBe(true);
    expect(atEdge({ live: true, total: 10 }, 5)).toBe(false);
    expect(atEdge({ live: false, total: 10 }, 10)).toBe(false);
    expect(within([[1, 2]], 1)).toBe(true);
    expect(within([[1, 2]], 2)).toBe(false);
  });
});
