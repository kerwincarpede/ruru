import { describe, expect, it } from "vitest";
import { exactClock } from "../../app/times";
import { arrangeIncident, type Plan } from "./arrange";
import { axisOf, hang } from "./lanes";
import { tellIncident, type IncidentStory } from "./model";
import { linesOf, rowsIn, type Box } from "./room";
import { busy, room as space, ROOMS, START } from "../../test/activity";
import { incidentDetail } from "../../test/incidents";

const NOW = START + 5000;
const LONG = "Sliding door between the kitchen and the veranda";
const alarm = (...names: string[]) => {
  const sensors = names.map((name, index) => ({ name, at: START + index }));
  return { startedBy: { kind: "alarm", camera: null, mode: "away", sensors }, alarms: [{ at: START, sensors }] } as never;
};
const STORIES: [string, IncidentStory][] = (
  [
    ["one camera", busy(1, 7)],
    ["one camera and one picture", busy(1, 1)],
    ["no picture", busy(1, 0)],
    ["three cameras", busy(3, 3)],
    ["ten cameras", busy(10, 4)],
    ["two sensors", busy(3, 2, alarm("Back door", "Kitchen motion"))],
    ["a long sensor", busy(2, 2, alarm(LONG))],
    ["four long sensors", busy(2, 2, alarm(LONG, `${LONG} 2`, `${LONG} 3`, `${LONG} 4`))],
    ["no answer and no report", busy(2, 2, { response: null, responses: [], report: null })],
    ["nothing recorded", incidentDetail({ started: START, ended: START + 60, cameras: ["front_door", "driveway"] })],
    ["no camera", incidentDetail({ started: START, ended: START + 60, cameras: [], startedBy: { kind: "recent", camera: null, mode: null, sensors: [] } })],
  ] as [string, ReturnType<typeof busy>][]
).map(([name, detail]) => [name, tellIncident(detail, detail, NOW)]);

const overlap = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;
const cardsOf = ({ monitor, sources, ai, report, answer }: Plan) => [["monitor", monitor], ...sources.map(({ box }, index) => [`source ${index}`, box]), ["ai", ai], ["report", report], ["answer", answer]].filter((one): one is [string, Box] => one[1] !== null);

describe.each(ROOMS)("on %s", (_, place) => {
  it.each(STORIES)("draws %s inside the room, with no card over another", (_name, story) => {
    const plan = arrangeIncident(story, place);
    const cards = cardsOf(plan);
    for (const [name, { x, y, w, h }] of cards) {
      expect.soft(x, `${name} left`).toBeGreaterThanOrEqual(-0.5);
      expect.soft(x + w, `${name} right`).toBeLessThanOrEqual(place.width + 0.5);
      expect.soft(y, `${name} top`).toBeGreaterThanOrEqual(-0.5);
      expect.soft(y + h, `${name} bottom`).toBeLessThanOrEqual(Math.max(place.height, plan.docked ? 0 : plan.height) + 0.5);
    }
    cards.forEach(([one, a], index) => cards.slice(index + 1).forEach(([two, b]) => expect.soft(overlap(a, b), `${one} over ${two}`).toBe(false)));
  });

  it.each(STORIES)("stands every picture of %s at its own time, clear of the others", (_name, story) => {
    const { lanes } = arrangeIncident(story, place);
    for (const { shots, x, band } of lanes) {
      const shown = shots.filter((shot) => shot.shown);
      for (const { box, shot, mark } of shots) {
        expect.soft(box.x + box.w / 2).toBeCloseTo(x(shot.play), 3);
        expect.soft(mark).toBeCloseTo(x(shot.play), 3);
      }
      for (const { box } of shown) {
        expect.soft(box.x).toBeGreaterThanOrEqual(band.x);
        expect.soft(box.x + box.w).toBeLessThanOrEqual(band.x + band.w + 1);
      }
      shown.forEach(({ box }, index) => shown.slice(index + 1).forEach((other) => expect.soft(overlap(box, other.box)).toBe(false)));
      if (shots.length > 0) expect.soft(shown.length).toBeGreaterThan(0);
    }
  });

  it.each(STORIES)("puts no time of %s over a picture of another, and says when pictures are left out", (_name, story) => {
    const { lanes, clocks, docked } = arrangeIncident(story, place);
    const shots = lanes.flatMap((lane) => lane.shots);
    const shown = shots.filter((one) => one.shown);
    const note = clocks.find((clock) => clock.note);
    expect(note?.text).toBe(shown.length < shots.length ? `${shown.length} of ${shots.length} pictures shown` : undefined);
    for (const { x, text } of clocks.filter((clock) => !clock.note)) {
      const under = lanes[0].shots.filter(({ box, below, shown: drawn }) => drawn && !below && Math.abs(box.x + box.w / 2 + (docked?.view.x ?? 0) - x) < box.w / 2);
      for (const { shot } of under) expect.soft(exactClock(shot.at)).toBe(text);
    }
  });

  it.each(STORIES)("gives every picture of %s the height of a finger where its lane has it, and none of its neighbours'", (_name, story) => {
    for (const { shots, band } of arrangeIncident(story, place).lanes) {
      const pressed = shots.map(({ box, reach }): Box => ({ x: box.x - reach.left, y: box.y - reach.top, w: box.w + reach.left + reach.right, h: box.h + reach.top + reach.bottom }));
      pressed.forEach((one, index) => {
        expect.soft(one.y).toBeGreaterThanOrEqual(band.y - 0.01);
        expect.soft(one.y + one.h).toBeLessThanOrEqual(band.y + band.h + 0.01);
        if (shots.every(({ shown }) => shown) && !shots.some(({ below }) => below)) expect.soft(one.h).toBeGreaterThanOrEqual(Math.min(44, band.h) - 0.01);
        pressed.slice(index + 1).forEach((other) => expect.soft(overlap(one, other)).toBe(false));
      });
    }
  });
});

describe("ten cameras", () => {
  const ten = STORIES[4][1];
  const large = ROOMS.filter(([, { layout }]) => layout !== "phone");

  it.each([...large, ["a narrow window", space(700, 656, "top")] as const])("show every picture on %s, each time at a place of its own", (_, place) => {
    const shots = arrangeIncident(ten, place).lanes.flatMap((lane) => lane.shots);
    expect(shots.every(({ shown }) => shown)).toBe(true);
    expect(Math.min(...shots.map(({ box }) => box.w))).toBeGreaterThanOrEqual(36);
    const sorted = shots.map(({ shot, mark }) => ({ play: shot.play, mark })).sort((one, two) => one.play - two.play);
    const [first, last] = [sorted[0], sorted[sorted.length - 1]];
    const pace = (last.mark - first.mark) / (last.play - first.play);
    sorted.slice(1).forEach(({ play, mark }, index) => expect.soft(mark - sorted[index].mark).toBeGreaterThanOrEqual(Math.min(10, (play - sorted[index].play) * pace * 0.4)));
  });
});

describe("on small screens", () => {
  const ten = STORIES[4][1];

  it.each(ROOMS.filter(([, { layout }]) => layout === "phone" || layout === "low"))("shows at least three whole lanes on %s", (_, place) => {
    const { docked } = arrangeIncident(ten, place);
    expect(docked?.rows.seen).toBeGreaterThanOrEqual(3);
    expect(docked?.rows.count).toBe(10);
    expect((docked?.view.h ?? 0) / (docked?.rows.height ?? 1)).toBeCloseTo(docked?.rows.seen ?? 0, 3);
    expect(docked?.rows.height).toBeGreaterThanOrEqual(40);
  });

  it.each([
    ["a phone", space(390, 600, "phone")],
    ["a computer", space(1440, 732, "desk")],
  ])("lets a sensor's card grow with its name on %s", (_, place) => {
    const [short, long] = [STORIES[0][1], STORIES[6][1]].map((story) => arrangeIncident(story, place).sources[0].box.h);
    expect(long).toBeGreaterThan(short + 10);
  });
});

describe("what the AI said at a look", () => {
  it.each(ROOMS.filter(([, { layout }]) => layout !== "phone" && layout !== "low"))("has room beside the owl on %s", (_, place) => {
    for (const { looks } of STORIES.map(([, story]) => arrangeIncident(story, place))) if (looks.side !== "under") expect(looks.w).toBeGreaterThanOrEqual(134);
  });
});

describe("three or more sensors", () => {
  const four = STORIES[7][1];

  it.each([
    ["a small phone", space(360, 456, "phone")],
    ["a turned phone", space(844, 260, "low")],
  ])("take one line each on %s, tall enough to press", (_, place) => {
    const { sources } = arrangeIncident(four, place);
    expect(sources.map(({ look }) => look)).toEqual(["slim", "slim", "slim", "slim"]);
    expect(sources[1].box.y - sources[0].box.y).toBeGreaterThanOrEqual(44);
  });
});

describe("an open Fold", () => {
  const fold = space(859, 706, "top");

  it("keeps every picture of the lanes clear of the crease", () => {
    const shown = arrangeIncident(STORIES[3][1], fold).lanes.flatMap(({ shots }) => shots.filter((shot) => shot.shown));
    expect(shown.length).toBeGreaterThan(3);
    for (const { box } of shown) expect(Math.max(859 / 2 - box.x - box.w, box.x - 859 / 2)).toBeGreaterThan(0);
  });

  it("does not push a single picture aside for it", () => {
    const [lane] = arrangeIncident(STORIES[1][1], fold).lanes;
    expect(lane.shots[0].mark).toBeLessThan((lane.from + lane.to) / 2);
  });
});

describe("a single picture", () => {
  it.each(ROOMS)("is large on %s, clear of its camera's name, and leaves the time after it in view", (_, place) => {
    const [lane] = arrangeIncident(STORIES[1][1], place).lanes;
    const [{ box, mark, shot }] = lane.shots;
    const until = lane.x(Math.max(...lane.track.seen.map(({ to }) => to)));
    expect(until - mark).toBeGreaterThan((lane.to - lane.from) * 0.18);
    expect(lane.x(shot.play)).toBe(mark);
    if (lane.look === "above") expect(box.y - box.h * 0.06).toBeGreaterThan(lane.label.y + 17);
  });
});

describe("the shared clock of the lanes", () => {
  it("gives pictures the room they need, and shares out the rest by time", () => {
    const at = axisOf([0, 1, 10], [{ from: 0, to: 1, space: 50 }], 200);
    expect(at?.[0]).toBe(0);
    expect(at?.[1]).toBeCloseTo(65);
    expect(at?.[2]).toBeCloseTo(200);
    expect(axisOf([0, 1], [{ from: 0, to: 1, space: 50 }], 40)).toBeNull();
  });

  it("treats the time before and after a picture alike", () => {
    const at = axisOf([0, 0, 10, 10], [{ from: 0, to: 1, space: 50 }, { from: 2, to: 3, space: 50 }], 200) as number[];
    expect(at[1]).toBeCloseTo(200 - at[2]);
  });

  it("leaves out pictures rather than moving them when there are too many", () => {
    const { tracks } = STORIES[0][1];
    const { shown, wide } = hang(tracks, { left: 0, right: 200, largest: 90, easy: 60, step: 1 });
    expect(wide).toBeGreaterThanOrEqual(60);
    expect(shown.size).toBeGreaterThan(1);
    expect(shown.size).toBeLessThan(7);
  });
});

describe("names and rows", () => {
  const { measure } = space(100, 100, "phone");

  it("counts the lines a name takes", () => {
    expect(linesOf("Gate", 100, 10, 600, measure)).toBe(1);
    expect(linesOf("Gate beam by the road", 60, 10, 600, measure)).toBe(2);
    expect(linesOf("Donaudampfschifffahrt", 60, 10, 600, measure)).toBe(2);
  });

  it("only ever has whole rows", () => {
    expect(rowsIn(500, 4, 60, 44)).toEqual({ height: 60, count: 4, seen: 4 });
    const cut = rowsIn(230, 10, 60, 44);
    expect(cut.seen).toBe(5);
    expect(cut.height * cut.seen).toBeCloseTo(230);
  });
});
