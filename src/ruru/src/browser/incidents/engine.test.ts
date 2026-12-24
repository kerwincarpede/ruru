import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exactClock } from "../../app/times";
import { incidentItem } from "../../test/incidents";
import { createEngine } from "./engine";
import type { Place } from "./place";
import { layOut, type Laid, type Row } from "./timeline";

const now = 1_700_000_000;
const VIEW = 600;
const row = (n: number): Row => ({ id: `i${n}`, started: now - n * 9000, ended: now - n * 9000 + 60, times: Array.from({ length: 5 }, (_, at) => now - n * 9000 + at * 10), alarm: false, live: false, turned: null, picture: null });
const lay = (from: number, to: number): Laid => {
  const rows = Array.from({ length: to - from }, (_, index) => row(from + index));
  return { ids: rows.map(({ id }) => id), geometry: layOut(rows, rows.map(() => 70), VIEW, now) };
};
const placeOf = (n: number, moment = 0) => ({ item: incidentItem({ id: `i${n}`, started: row(n).started }), moment: { at: row(n).times[moment] } }) as unknown as Place;

let scrolled: number;
let content: number;
let view: number;
let parts: { scroller: HTMLElement; list: HTMLElement; playhead: HTMLElement; clock: HTMLElement };
let scrubbed: [string, number][];
let rested: number;
let engine: ReturnType<typeof createEngine>;
let laid: Laid;

const cards = (to: Laid) => ({ cards: to.ids.map(() => document.createElement("button")), labels: to.ids.map(() => document.createElement("span")) });
const pass = (time: number) => vi.advanceTimersByTime(time);
const number = (element: HTMLElement) => Number(/, (-?[\d.]+)px, 0\)/.exec(element.style.transform)?.[1]);
const head = () => number(parts.playhead);
const offset = () => -number(parts.list);
const frames = (count: number) =>
  Array.from({ length: count }, () => {
    pass(16);
    return head();
  });
const user = (top: number) => {
  parts.scroller.scrollTop = top;
  engine.scroll();
};

beforeEach(() => {
  vi.useFakeTimers();
  scrubbed = [];
  rested = 0;
  scrolled = 0;
  view = VIEW;
  const make = () => document.createElement("div");
  parts = { scroller: make(), list: make(), playhead: make(), clock: make() };
  laid = lay(0, 20);
  content = VIEW + laid.geometry.points[laid.geometry.points.length - 1].s;
  Object.defineProperties(parts.scroller, {
    scrollTop: { configurable: true, get: () => scrolled, set: (to: number) => (scrolled = Math.max(0, Math.min(Math.round(to), content - VIEW))) },
    clientHeight: { get: () => view },
    scrollHeight: { get: () => content },
  });
  engine = createEngine(parts, { scrub: (id, at) => scrubbed.push([id, at]), onRest: () => (rested += 1) });
  engine.lay(laid, cards(laid), placeOf(4, 2));
  pass(500);
});
afterEach(() => {
  engine.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the timeline under a finger", () => {
  it("shows the moment the page is at, without asking for another", () => {
    expect(parts.clock.textContent).toBe(exactClock(row(4).times[2]));
    expect(scrubbed).toEqual([]);
    expect(engine.busy()).toBe(false);
  });

  it("tells each moment it passes, and rests on one", () => {
    const start = head();
    engine.grab(start, false);
    expect(engine.busy()).toBe(true);
    for (let y = start; y < start + 150; y += 6) {
      engine.drag(y);
      pass(16);
      expect(head()).toBeCloseTo(y, 0);
    }
    expect(scrubbed.length).toBeGreaterThan(3);
    engine.release();
    pass(16);
    const last = scrubbed[scrubbed.length - 1];
    expect(parts.clock.textContent).toBe(exactClock(last[1]));
    pass(1500);
    expect(parts.clock.textContent).toBe(exactClock(last[1]));
    expect(engine.busy()).toBe(false);
    expect(rested).toBe(1);
  });

  it("says the time of the picture shown as soon as it is let go in a quiet time", () => {
    const { boxes } = laid.geometry;
    engine.grab(boxes[4].y + boxes[4].height + 8 - offset(), true);
    pass(16);
    engine.release();
    pass(16);
    const [, at] = scrubbed[scrubbed.length - 1] ?? ["", row(4).times[2]];
    expect(parts.clock.textContent).toBe(exactClock(at));
  });

  it("does nothing on a release without a press", () => {
    engine.release();
    expect(rested).toBe(0);
  });
});

describe("the scrolled timeline", () => {
  it("goes along with the scroll, and settles when it stops", () => {
    engine.wheel();
    user(scrolled + 200);
    pass(16);
    expect(scrubbed.length).toBeGreaterThan(0);
    expect(engine.busy()).toBe(true);
    pass(1500);
    expect(engine.busy()).toBe(false);
    expect(rested).toBe(1);
  });

  it("waits for the finger to leave", () => {
    engine.touch(true);
    user(scrolled + 100);
    pass(3000);
    expect(engine.busy()).toBe(true);
    engine.touch(false);
    pass(1500);
    expect(engine.busy()).toBe(false);
  });

  it("stops where a finger is put on it", () => {
    engine.follow(placeOf(12));
    pass(48);
    engine.touch(true);
    const at = head() + offset();
    pass(200);
    expect(head() + offset()).toBeCloseTo(at, 0);
    engine.touch(false);
    pass(1500);
    expect(rested).toBe(1);
  });

  it("does not take the end moving up for a finger", () => {
    engine.follow(placeOf(19));
    pass(3000);
    scrubbed = [];
    content -= 60;
    parts.scroller.scrollTop = scrolled;
    engine.scroll();
    pass(1000);
    expect(scrubbed).toEqual([]);
    expect(rested).toBe(0);
  });
});

describe("a timeline laid out again", () => {
  it("leaves the scroll alone where the browser only keeps whole pixels", () => {
    const writes: number[] = [];
    const { s } = laid.geometry.points[4 * 5 + 2];
    Object.defineProperty(parts.scroller, "scrollTop", { get: () => s - 0.7, set: (to: number) => writes.push(to) });
    engine.lay(laid, cards(laid), placeOf(4, 2));
    pass(100);
    expect(writes).toEqual([]);
  });
});

describe("a timeline of another size", () => {
  const turn = (to: number) => {
    view = to;
    scrolled -= 300;
    engine.scroll();
    pass(1000);
  };

  it("keeps its moment", () => {
    turn(900);
    expect(scrubbed).toEqual([]);
  });

  it("keeps its moment after the wheel was turned at the end", () => {
    engine.wheel();
    pass(1000);
    turn(900);
    expect(scrubbed).toEqual([]);
    expect(engine.busy()).toBe(false);
  });
});

describe("the timeline by itself", () => {
  it("goes softly to what is chosen elsewhere", () => {
    engine.follow(placeOf(9));
    const before = head() + offset();
    pass(32);
    expect(head() + offset()).toBeGreaterThan(before);
    pass(3000);
    expect(head() + offset()).toBeCloseTo(laid.geometry.points.find(({ at }) => at === row(9).times[0])?.y ?? 0, 0);
    engine.follow({ item: null } as Place);
    expect(scrubbed).toEqual([]);
  });

  it("goes there at once for those who want less motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    engine.follow(placeOf(9));
    expect(head() + offset()).toBeCloseTo(laid.geometry.points.find(({ at }) => at === row(9).times[0])?.y ?? 0, 0);
  });

  it("stays in place when a new incident comes, also while it settles", () => {
    engine.stop();
    laid = lay(3, 20);
    engine.lay(laid, cards(laid), placeOf(6, 2));
    pass(500);
    const still = head();
    const more = lay(2, 20);
    engine.lay(more, cards(more), placeOf(6, 2));
    expect(head()).toBeCloseTo(still, 0);
    pass(1500);
    engine.follow(placeOf(11));
    pass(80);
    const going = head();
    const again = lay(1, 20);
    engine.lay(again, cards(again), placeOf(11));
    expect(head()).toBeCloseTo(going, 0);
    const steps = frames(150);
    steps.slice(1).forEach((y, index) => expect(Math.abs(y - steps[index])).toBeLessThan(40));
    expect(parts.clock.textContent).toBe(exactClock(row(11).times[0]));
  });

  it("keeps the finger's place when the list changes under it", () => {
    engine.grab(300, true);
    pass(600);
    engine.lay(laid, cards(laid), placeOf(4, 2));
    expect(head()).toBeCloseTo(300, 0);
    expect(engine.busy()).toBe(true);
  });
});
