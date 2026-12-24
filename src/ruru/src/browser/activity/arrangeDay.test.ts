import { describe, expect, it } from "vitest";
import type { IncidentDetail } from "../../app/api";
import { arrangeDay, dayPaths, inView, linksOf } from "./arrangeDay";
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

  it.each(DAYS)("puts the headings of %s over what they name, clear of everything", (_name, day) => {
    const { heads, card, ai, nodes, sources, cameras } = arrangeDay(day, place);
    const inside = [sources, cameras].flatMap(({ view, nodes: placed }) => placed.map(({ box }) => ({ ...box, x: view.x + box.x, y: view.y + box.y })).filter(({ y }) => y < view.y + view.h));
    for (const { x, y } of heads) for (const box of [card, ai, ...nodes.map((one) => one.box), ...inside]) expect.soft(overlap({ x: x - 20, y, w: 40, h: 16 }, box)).toBe(false);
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
      for (const [, place] of ROOMS) {
        const drawn = arrangeDay(one, place);
        expect(dayPaths(one, drawn, { sources: 0, cameras: 0 }).paths.size).toBe(linksOf(one, drawn).length);
      }
  });

  it("follows the cameras as they scroll, and dims what is out of view", () => {
    const { rows, view } = plan.cameras;
    expect(rows.seen).toBeLessThan(rows.count);
    const wide = arrangeDay(day, room(1440, 732, "desk"));
    const row = wide.cameras.rows.height;
    const before = dayPaths(day, wide, { sources: 0, cameras: 0 });
    const after = dayPaths(day, wide, { sources: 0, cameras: row });
    const second = day.links.find(({ from, to }) => from === `source:camera:Camera 1` && to === "camera:camera_1")?.key as string;
    const y = ({ paths }: typeof before) => paths.get(second)?.points.at(-1)?.[1] as number;
    expect(y(before) - y(after)).toBeCloseTo(row);
    const unseen = inView(wide.cameras, 0).filter(({ there }) => !there);
    expect(unseen.length).toBeGreaterThan(0);
    for (const { node } of unseen) for (const { key, to } of day.links) if (to === node.key) expect(before.faint.has(key)).toBe(true);
    expect(before.faint.size).toBeGreaterThanOrEqual(unseen.length);
    const hidden = inView(plan.cameras, 0).filter(({ there }) => !there);
    for (const { box } of hidden) expect(box.y + box.h / 2).toBeLessThanOrEqual(view.y + view.h + 0.5);
  });
});

describe("a day with many cameras on a small screen", () => {
  const day = DAYS[2][1];
  const small = ROOMS.filter(([, { layout }]) => layout === "phone" || layout === "low");

  it.each(small.filter(([, { height }]) => height > 440))("has all ten in view, two abreast, on %s", (_, place) => {
    const { cameras, frame } = arrangeDay(day, place);
    expect(cameras.nodes).toHaveLength(10);
    expect(cameras.abreast).toBe(2);
    expect(cameras.rows.seen).toBe(cameras.rows.count);
    for (const { box } of cameras.nodes) {
      expect(cameras.view.y + box.y).toBeGreaterThanOrEqual((frame as Box).y - 0.5);
      expect(cameras.view.y + box.y + box.h).toBeLessThanOrEqual((frame as Box).y + (frame as Box).h + 0.5);
    }
  });

  it("draws one line for all cameras of a start, lit at the times they were", () => {
    const together = linksOf(day, arrangeDay(day, room(390, 600, "phone")));
    const apart = linksOf(day, arrangeDay(day, room(1440, 732, "desk")));
    expect(apart).toBe(day.links);
    expect(together.filter(({ to }) => to === "ai")).toHaveLength(1);
    const timesOf = (links: typeof apart, to: (key: string) => boolean) => links.filter((link) => to(link.to)).flatMap(({ incidents, lit }) => incidents.map((incident, index) => ({ incident, at: lit[index] })));
    const first = new Map<number, number>();
    for (const { incident, at } of timesOf(apart, (key) => key === "ai")) first.set(incident, Math.min(at, first.get(incident) ?? Infinity));
    expect(new Map(timesOf(together, (key) => key === "ai").map(({ incident, at }) => [incident, at]))).toEqual(first);
    const kept = (links: typeof apart) => links.filter(({ from }) => from === "ai" || from.startsWith("threat:")).map(({ key }) => key);
    expect(kept(together)).toEqual(kept(apart));
  });
});

describe("a quiet day on a phone", () => {
  it("shows its incident large, and a busy one small", () => {
    const place = room(390, 640, "phone");
    const [quiet, full] = [DAYS[0][1], DAYS[2][1]].map((day) => arrangeDay(day, place).card);
    expect(quiet.look).toBe("stack");
    expect(quiet.h).toBeGreaterThan(200);
    expect(full.look).toBe("row");
  });
});

describe("the headings", () => {
  it.each([
    ["a phone", room(390, 620, "phone")],
    ["a Fold", room(859, 706, "top")],
    ["a turned Fold", room(954, 616, "side")],
  ])("name every column of a quiet day on %s", (_, place) => {
    const texts = arrangeDay(DAYS[1][1], place).heads.map(({ text }) => text);
    for (const text of ["Started by", "Cameras", "Threat", "Answer"]) expect(texts).toContain(text);
  });
});

describe("a camera's tile", () => {
  const { nodes } = arrangeDay(story([camera(0), camera(1), camera(2, { pictures: [] })]), room(859, 706, "top")).cameras;

  it("is low until it has a picture, around the same middle", () => {
    const [{ box, bare, picture }] = nodes;
    expect(picture).toBe(true);
    expect(bare.h).toBeLessThan(box.h / 2);
    expect(bare.y + bare.h / 2).toBeCloseTo(box.y + box.h / 2);
  });

  it("stays low when it never gets one", () => {
    expect(nodes[2].picture).toBe(false);
    expect(nodes[2].box).toEqual(nodes[2].bare);
  });
});
