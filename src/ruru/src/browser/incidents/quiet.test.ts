import { describe, expect, it } from "vitest";
import type { FootagePiece } from "../../app/api";
import { footage } from "../../test/incidents";
import { reelOfFootage } from "./footage";
import { jumpFrom, quietAt, quietOf as quietIn, stepOver } from "./quiet";

const quietOf = (one: ReturnType<typeof footage>, alarms?: number[]) => quietIn(reelOfFootage("a1", one), one, alarms);

type Tracked = [from: number, to: number][] | null;

function film(pieces: [camera: string, from: number, to: number, tracked: Tracked][], triggers: number[] = []) {
  const made = footage(pieces.map(([camera, from, to]) => [camera, from, to]), { triggers });
  const tracked = pieces.map(([, , , spans]): FootagePiece["tracked"] => spans && spans.map(([from, to]) => [from * 1000, to * 1000]));
  return { ...made, pieces: made.pieces.map((piece, index) => ({ ...piece, tracked: tracked[index] })) };
}

describe("the quiet parts of a video", () => {
  it("are the time without anything tracked, less a few seconds on either side", () => {
    expect(quietOf(film([["gate", 1000, 1100, [[1030, 1040]]]]))).toEqual([
      { from: 0, to: 27 },
      { from: 43, to: 100 },
    ]);
  });

  it("never include the moment of the alarm", () => {
    const quiet = [
      { from: 0, to: 17 },
      { from: 23, to: 57 },
    ];
    const both = (triggers: number[]) => film([["gate", 1000, 1100, [[1060, 1100]]], ["yard", 1000, 1050, []]], triggers);
    expect(quietOf(both([1020]))).toEqual(quiet);
    expect(quietOf(both([]), [1020])).toEqual(quiet);
  });

  it("are quiet on every camera that is shown", () => {
    expect(quietOf(film([["gate", 1000, 1100, []], ["yard", 1000, 1050, [[1000, 1050]]]]))).toEqual([{ from: 50, to: 100 }]);
  });

  it("follow the video where time was cut out of it", () => {
    expect(quietOf(film([["gate", 1000, 1100, [[1090, 1100]]], ["gate", 1500, 1560, [[1500, 1510]]]]))).toEqual([
      { from: 0, to: 87 },
      { from: 113, to: 160 },
    ]);
  });

  it("are not worth a jump when they are very short", () => {
    expect(quietOf(film([["gate", 1000, 1100, [[1004, 1040], [1047, 1060], [1050, 1096]]]]))).toEqual([]);
  });

  it("leave out what Frigate said nothing about", () => {
    expect(quietOf(film([["gate", 1000, 1020, null], ["yard", 1000, 1050, [[1000, 1010]]]]))).toEqual([{ from: 20, to: 50 }]);
  });

  it("are none when nothing was tracked, so all of it plays", () => {
    expect(quietOf(film([["gate", 1000, 1100, []], ["yard", 1000, 1050, null]], [1020]))).toEqual([]);
    expect(quietOf(film([["gate", 1000, 1100, null]], [1020]))).toEqual([]);
  });
});

describe("playing past the quiet parts", () => {
  const quiet = [
    { from: 0, to: 20 },
    { from: 40, to: 60 },
    { from: 90, to: 100 },
  ];

  it("jumps to where a quiet part ends, and leaves the rest alone", () => {
    expect(jumpFrom(quiet, 0, null)).toBe(20);
    expect(jumpFrom(quiet, 30, null)).toBeNull();
    expect(jumpFrom(quiet, 40, null)).toBe(60);
    expect(jumpFrom(quiet, 95, null)).toBe(100);
  });

  it("does not jump again when the video lands just before the end of one", () => {
    expect(jumpFrom(quiet, 59.98, null)).toBeNull();
    expect(quietAt(quiet, 59.9)).toBe(quiet[1]);
  });

  it("plays a quiet part someone went into, then skips the next", () => {
    expect(jumpFrom(quiet, 45, 45)).toBeNull();
    expect(jumpFrom(quiet, 59, 45)).toBeNull();
    expect(jumpFrom(quiet, 91, 45)).toBe(100);
    expect(jumpFrom(quiet, 45, 30)).toBe(60);
  });

  it("steps over a quiet part both ways, but stays in one that is playing", () => {
    expect(stepOver(quiet, 30, 5)).toBe(35);
    expect(stepOver(quiet, 38, 5)).toBe(60);
    expect(stepOver(quiet, 62, -5)).toBe(37);
    expect(stepOver(quiet, 50, 5)).toBe(55);
    expect(stepOver(quiet, 50, -5)).toBe(45);
  });
});
