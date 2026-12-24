import { describe, expect, it } from "vitest";
import { BeatKeeper, MAX_STRETCH_S, beat } from "./beat";

describe("beat", () => {
  it("is the frame interval of a steady stream, rounded to whole frames a second", () => {
    expect(beat(Array(10).fill(0.0667))).toBeCloseTo(1 / 15, 10);
    expect(beat(Array(10).fill(1.001 / 30))).toBeCloseTo(1 / 30, 10);
    expect(beat(Array(10).fill(0.2))).toBe(0.2);
  });

  it("is nothing for a stream that is new, uneven, slow or at an odd rate", () => {
    expect(beat(Array(9).fill(0.1))).toBeUndefined();
    expect(beat([...Array(20).fill(0.1), 0.13])).toBeUndefined();
    expect(beat(Array(10).fill(0.08))).toBeUndefined();
    expect(beat(Array(10).fill(0.25))).toBeUndefined();
  });
});

const steps = (times: number[]) => times.slice(1).map((time, i) => time - times[i]);
const offGrid = (time: number, every: number) => Math.abs(time / every - Math.round(time / every)) * every;

function expectSmooth(raw: number[], at: number[]) {
  const wanted = steps(raw);
  let longest = 0;
  const rough = steps(at).filter((step, i) => {
    longest = Math.max(longest, wanted[i]);
    return step < 0.49 * wanted[i] || step > wanted[i] + MAX_STRETCH_S + 1e-6 || step >= 2 * longest;
  });
  expect(rough).toEqual([]);
}

describe("BeatKeeper", () => {
  it("shows streams whose rates divide each other at the same moments, whatever their own clocks say", () => {
    const placed = ([[0.1, 0.03, 7.013], [0.2, 0.17, 3.4]] as const).map(([every, first, offset]) => {
      const keeper = new BeatKeeper();
      return Array.from({ length: 40 }, (_, i) => keeper.place(first + i * every, every, offset) + offset).slice(5);
    });
    for (const due of placed.flat()) expect(offGrid(due, 0.1)).toBeLessThan(1e-6);
    for (const due of placed[1]) expect(offGrid(due, 0.2)).toBeLessThan(1e-6);
  });

  it.each([1, 2, 4.97, 4.995, 5, 5.005, 25, 29.97])("keeps a stream of %s frames a second going for 10 minutes without drifting, stopping or leaving a hole", (rate) => {
    const every = 1 / Math.round(rate);
    for (let phase = 0; phase < 1; phase += 0.1) {
      const keeper = new BeatKeeper();
      const offset = phase * every;
      const raw = Array.from({ length: Math.round(600 * rate) }, (_, i) => i / rate);
      const at = raw.map((time) => keeper.place(time, every, offset));
      expect(Math.max(...at.map((time, i) => Math.abs(time - raw[i])))).toBeLessThan(0.8 * every);
      expectSmooth(raw, at);
      const slips = 600 * Math.abs(rate - Math.round(rate)) + 2;
      expect(at.filter((time) => offGrid(time + offset, every) > 1e-6).length).toBeLessThanOrEqual(slips * Math.ceil(every / MAX_STRETCH_S + 1));
    }
  });

  it("stays smooth when a camera is uneven, loses frames and its offset is found again", () => {
    for (const every of [0.5, 0.2, 0.1, 1 / 15, 0.04]) {
      const keeper = new BeatKeeper();
      const raw: number[] = [];
      const at: number[] = [];
      for (let i = 0, time = 0; i < 600; i++) {
        time += every * (i % 50 === 49 ? 2 : 1);
        raw.push(time + ((i * 7) % 5) * Math.min(0.003, every / 20));
        at.push(keeper.place(raw[i], i % 50 >= 20 && i % 50 < 49 ? every : undefined, i % 170 === 0 ? undefined : Math.floor(i / 170) * 0.37));
      }
      expectSmooth(raw, at);
    }
  });

  it("evens out frames that come a little early or late", () => {
    const keeper = new BeatKeeper();
    const at = Array.from({ length: 50 }, (_, i) => keeper.place(i * 0.1 + (i % 3) * 0.008, 0.1, 0.04));
    for (const step of steps(at.slice(4))) expect(step).toBeCloseTo(0.1, 6);
  });

  it("goes back to the stream's own times without a frame going back or jumping", () => {
    const keeper = new BeatKeeper();
    const raw = Array.from({ length: 16 }, (_, i) => i * 0.1);
    const at = raw.map((time, i) => keeper.place(time, i < 6 ? 0.1 : undefined, 0.03));
    expectSmooth(raw, at);
    expect(at[15]).toBeCloseTo(1.5, 6);
  });

  it("keeps the parts of one frame together, however many, and starts again when a stream's times go back", () => {
    const keeper = new BeatKeeper();
    let last = keeper.place(5, 0.1, 0.03);
    for (let i = 1; i <= 8; i++) {
      const at = keeper.place(5 + i * 0.001, undefined, undefined);
      expect(at - last).toBeCloseTo(0.001, 6);
      last = at;
    }
    expect(keeper.place(5.1, 0.1, 0.03)).toBeGreaterThan(last);
    expect(keeper.place(1, 0.1, 0.03)).toBe(1);
  });
});
