import { describe, expect, it } from "vitest";
import type { IncidentDetail } from "../../app/api";
import { arrangeDay, dayPaths, inView } from "./arrangeDay";
import { tellDay, type DayStory } from "./day";
import type { Box } from "./room";
import { busy, HOUR, picture, ROOMS, room, seen, START } from "../../test/activity";

const NOW = START + 20 * HOUR;
const story = (details: IncidentDetail[]) => tellDay(details, (id) => details.find((one) => one.id === id) ?? null, NOW) as DayStory;
const camera = (index: number, more: Partial<IncidentDetail> = {}) => {
  const at = START + index * HOUR;
  const name = `camera_${index}`;
  return busy(1, 0, { id: `c${index}`, started: at, ended: at + 60, cameras: [name], pictures: [picture(name, at)], events: [seen(name, at, at + 5)], startedBy: { kind: "camera", camera: name, mode: null, sensors: [] }, alarms: [], ...more });
};
const threats = (["none", "low", "medium", "high", null] as const).map((threat, index) => camera(index, { threat, response: index === 1 ? "confirmed" : index === 2 ? "dismissed" : null, responses: [] }));
const DAYS: [string, DayStory][] = [
  ["one short incident", story([camera(0)])],
  ["a quiet day", story([camera(0), camera(1), camera(2)])],
  ["a busy day", story([busy(10, 4), camera(3), camera(4), camera(5)])],
  ["every threat and answer", story(threats)],
  ["eighteen cameras", story(Array.from({ length: 18 }, (_, index) => camera(index)))],
];
const overlap = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;

describe.each(ROOMS)("on %s", (_, place) => {
  it.each(DAYS)("keeps everything of %s in the room, and apart", (_name, day) => {
    const plan = arrangeDay(day, place);
    const boxes: [string, Box][] = [["card", plan.card], ["ai", plan.ai], ["sources", plan.sources.view], ["cameras", plan.cameras.view], ...plan.nodes.map(({ node, box }): [string, Box] => [node.key, box])];
    for (const [name, { x, y, w, h }] of boxes) {
      expect.soft(x, `${name} left`).toBeGreaterThanOrEqual(-0.5);
      expect.soft(x + w, `${name} right`).toBeLessThanOrEqual(place.width + 0.5);
      expect.soft(y, `${name} top`).toBeGreaterThanOrEqual(-0.5);
      expect.soft(y + h, `${name} bottom`).toBeLessThanOrEqual(place.height + 0.5);
      expect.soft(h, `${name} height`).toBeGreaterThan(20);
    }
    boxes.forEach(([one, a], index) => boxes.slice(index + 1).forEach(([two, b]) => expect.soft(overlap(a, b), `${one} over ${two}`).toBe(false)));
  });

  it.each(DAYS)("has whole rows of %s, tall enough to press", (_name, day) => {
    const { sources, cameras } = arrangeDay(day, place);
    for (const { rows, view, nodes } of [sources, cameras]) {
      expect(rows.height * rows.seen).toBeLessThanOrEqual(view.h + 0.5);
      expect(rows.height).toBeGreaterThanOrEqual(Math.min(44, view.h));
      if (rows.seen === rows.count) for (const { box } of nodes) expect(box.y + box.h).toBeLessThanOrEqual(view.h + 0.5);
      else expect(rows.height * rows.seen).toBeCloseTo(view.h);
    }
  });
});

describe("the lines of a day", () => {
  const day = DAYS[4][1];
  const plan = arrangeDay(day, room(390, 600, "phone"));

  it("draws each link", () => {
    for (const [, one] of DAYS)
      for (const [, place] of ROOMS) expect(dayPaths(one, arrangeDay(one, place), { sources: 0, cameras: 0 }).paths.size).toBe(one.links.length);
  });

  it("follows the cameras as they scroll, and dims what is out of view", () => {
    const { rows, view } = plan.cameras;
    expect(rows.seen).toBeLessThan(rows.count);
    const before = dayPaths(day, plan, { sources: 0, cameras: 0 });
    const after = dayPaths(day, plan, { sources: 0, cameras: rows.height });
    const second = day.links.find(({ from, to }) => from === `source:camera:Camera 1` && to === "camera:camera_1")?.key as string;
    const y = ({ paths }: typeof before) => paths.get(second)?.points.at(-1)?.[1] as number;
    expect(y(before) - y(after)).toBeCloseTo(rows.height);
    expect(before.faint.has("camera:camera_17>ai") || before.faint.size > 0).toBe(true);
    const hidden = inView(plan.cameras, 0).filter(({ there }) => !there);
    for (const { box } of hidden) expect(box.y + box.h / 2).toBeLessThanOrEqual(view.y + view.h + 0.5);
  });
});
