import { describe, expect, it } from "vitest";
import type { FootagePiece } from "../../app/api";
import { footage } from "../../test/incidents";
import { busyReel } from "./busy";
import { camerasAt, reelOfFootage, timeOf, type Spot } from "./footage";

type Recording = [camera: string, from: number, to: number, tracked: [from: number, to: number][] | null];

function wallOf(recordings: Recording[], held: Spot | null = null) {
  const made = footage(recordings.map(([camera, from, to]) => [camera, from, to]));
  const pieces = made.pieces.map((piece, index): FootagePiece => ({ ...piece, tracked: recordings[index][3]?.map(([from, to]) => [from * 1000, to * 1000]) ?? null }));
  const film = { ...made, pieces };
  const whole = reelOfFootage("a1", film);
  const reel = busyReel(whole, film, held);
  return { whole, reel, at: (time: number) => camerasAt(reel, time).map(({ camera }) => camera) };
}

describe("the cameras on the wall", () => {
  it("are only those where something was tracked then, or a few seconds before or after", () => {
    const { at, reel, whole } = wallOf([
      ["gate", 1000, 1080, [[1005, 1025]]],
      ["yard", 1000, 1080, [[1020, 1040]]],
      ["street", 1000, 1080, []],
    ]);
    expect(at(10)).toEqual(["gate"]);
    expect(at(18)).toEqual(["gate", "yard"]);
    expect(at(27)).toEqual(["gate", "yard"]);
    expect(at(30)).toEqual(["yard"]);
    expect([reel.length, reel.runs], "no time goes").toEqual([whole.length, whole.runs]);
  });

  it("are one while nothing is tracked: the last that was busy, or else the next", () => {
    const { at } = wallOf([
      ["street", 1000, 1100, []],
      ["gate", 1000, 1060, [[1020, 1030]]],
      ["yard", 1000, 1100, [[1070, 1080]]],
    ]);
    expect(at(0)).toEqual(["gate"]);
    expect(at(50)).toEqual(["gate"]);
    expect(at(62), "the gate stopped recording").toEqual(["yard"]);
    expect(at(95)).toEqual(["yard"]);
  });

  it("stay through a short pause", () => {
    const { at } = wallOf([
      ["gate", 1000, 1100, [[1010, 1020], [1034, 1040]]],
      ["yard", 1000, 1100, [[1000, 1100]]],
    ]);
    expect(at(27)).toEqual(["yard", "gate"]);
    expect(at(60)).toEqual(["yard"]);
  });

  it("are all of them when nothing says which one matters", () => {
    expect(wallOf([["gate", 1000, 1030, []], ["yard", 1000, 1030, []]]).at(5)).toEqual(["gate", "yard"]);
    expect(wallOf([["gate", 1000, 1030, null], ["yard", 1000, 1030, null]]).at(5)).toEqual(["gate", "yard"]);
    const later = wallOf([["gate", 1000, 1030, []], ["yard", 1000, 1030, []], ["gate", 2000, 2030, [[2005, 2020]]], ["yard", 2000, 2030, []]]);
    expect(later.at(5), "of that stretch").toEqual(["gate", "yard"]);
    expect(later.at(40)).toEqual(["gate"]);
  });

  it("include a quiet one someone chose, until its quiet part ends", () => {
    const recordings: Recording[] = [
      ["gate", 1000, 1100, [[1000, 1090]]],
      ["yard", 1000, 1100, [[1010, 1020], [1060, 1070]]],
    ];
    const spot = { at: 1040, camera: "yard" };
    const { at, reel } = wallOf(recordings, spot);
    expect(timeOf(reel, spot)).toBe(40);
    expect(at(40)).toEqual(["gate", "yard"]);
    expect(at(65)).toEqual(["gate", "yard"]);
    expect(at(80)).toEqual(["gate"]);
    const without = wallOf(recordings);
    expect(without.at(40)).toEqual(["gate"]);
    expect(timeOf(without.reel, spot), "found also while it is not shown").toBe(40);
  });
});
