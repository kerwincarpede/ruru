import { describe, expect, it } from "vitest";
import { footage } from "../../test/incidents";
import { camerasAt, covers, footageAddress, marksOf, originalAddress, reelOfFootage, sceneAt, shows, spotOn, timeOf } from "./footage";
import { realAt } from "./reel";

const film = footage([["gate", 1000, 1020], ["yard", 1004, 1010], ["gate", 1050, 1060]], { triggers: [1005, 1030] });
const reel = reelOfFootage("a1", film);
const cameras = (one: typeof reel, time: number) => camerasAt(one, time).map(({ camera }) => camera);
const scene = (from: number, to: number, ...cameras: string[]) => ({ from, to, cameras, why: "Someone" });
const cut = (...scenes: ReturnType<typeof scene>[]) => ({ at: 1, model: "eyes", scenes });

describe("the footage on the clock", () => {
  it("only goes forward, with cameras that saw the same moment side by side", () => {
    expect(reel.length).toBe(30);
    expect(cameras(reel, 2)).toEqual(["gate"]);
    expect(cameras(reel, 6)).toEqual(["gate", "yard"]);
    expect(cameras(reel, 25)).toEqual(["gate"]);
    const clock = Array.from({ length: 300 }, (_, tenth) => realAt(reel, tenth / 10));
    expect(clock).toEqual([...clock].sort((a, b) => a - b));
    expect(realAt(reel, 20)).toBe(1050);
  });

  it("finds each camera where the one file has it", () => {
    const inFile = (time: number) => camerasAt(reel, time).map(({ starts }) => realAt(reel, time) - starts);
    expect(inFile(6), "the yard comes after all 20 seconds of the gate").toEqual([6, 22]);
    expect(inFile(20)).toEqual([26]);
  });

  it("is found again from a moment, on the same camera where it can be", () => {
    for (const time of [0, 6, 12.5, 25]) expect(timeOf(reel, { at: realAt(reel, time), camera: "gate" })).toBeCloseTo(time);
    expect(timeOf(reel, { at: 1005, camera: "" })).toBe(5);
    expect(timeOf(reel, { at: 1055, camera: "yard" }), "the yard has nothing then").toBe(25);
    expect(timeOf(reel, { at: 1024, camera: "gate" }), "the nearest edge of a gap").toBeCloseTo(20, 1);
    expect(timeOf(reel, { at: 5, camera: "gate" })).toBe(0);
  });

  it("covers a moment only where there is a picture of it", () => {
    expect(covers(film, 1006, "yard")).toBe(true);
    expect(covers(film, 999.5, "gate"), "just before").toBe(true);
    expect(covers(film, 1015, "yard")).toBe(false);
    expect(covers(film, 1015)).toBe(true);
    expect(covers(film, 1030)).toBe(false);
  });
});

describe("one camera", () => {
  it("is found where it saw the same moment, or from the start of what it saw nearest to it", () => {
    expect(spotOn(film, "yard", 1006)).toEqual({ at: 1006, camera: "yard" });
    expect(spotOn(film, "yard", 1030)).toEqual({ at: 1004, camera: "yard" });
    expect(spotOn(film, "gate", 1048)).toEqual({ at: 1050, camera: "gate" });
    expect(spotOn(film, "street", 1006)).toBeNull();
  });
});

describe("the AI's cut", () => {
  const made = cut(scene(1002, 1008, "yard", "gate"), scene(1008, 1012, "gate"), scene(1030, 1040, "gate"), scene(1052, 1055, "gate"));
  const short = reelOfFootage("a1", film, made);

  it("shows only its scenes and their cameras, the most important one large", () => {
    expect(short.length).toBe(10 + 3);
    expect(cameras(short, 1)).toEqual(["gate"]);
    expect(camerasAt(short, 3).map(({ camera, lead }) => [camera, lead])).toEqual([["yard", true], ["gate", false]]);
    expect(cameras(short, 7)).toEqual(["gate"]);
    expect(realAt(short, 10)).toBe(1052);
    expect(shows(short, { at: 1015, camera: "gate" })).toBe(false);
    expect(shows(short, { at: 1005, camera: "" })).toBe(true);
    expect(sceneAt(made, 1009)?.cameras).toEqual(["gate"]);
    expect(sceneAt(made, 1045)).toBeNull();
  });

  it("is empty when the video no longer has any of it", () => {
    const none = reelOfFootage("a1", film, cut(scene(1030, 1040, "gate")));
    expect(none.length).toBe(0);
    expect(camerasAt(none, 0)).toEqual([]);
  });

  it("marks every scene", () => {
    const marks = marksOf(short, film.triggers, made).map(({ at, kind }) => [kind, Math.round(at * 13)]);
    expect(marks).toEqual([["cut", 10], ["cut", 6], ["trigger", 3]]);
  });
});

describe("the bar of the footage", () => {
  it("marks where time was left out, and the trigger once", () => {
    const marks = marksOf(reel, film.triggers).map(({ at, kind }) => [kind, Math.round(at * 30)]);
    expect(marks).toEqual([["cut", 20], ["trigger", 5]]);
  });
});

describe("the files", () => {
  it("are the version that is there, and Frigate's own recording of a part", () => {
    expect(footageAddress("a1", { ...film, number: 4 })).toBe("/files/a1/footage-4.mp4");
    const yard = footage([["gate", 1000, 1020], ["back yard", 1004.6, 1010.1]]);
    const one = reelOfFootage("a1", yard);
    expect(originalAddress("a1", yard, one, 6, "back yard")).toBe("/files/a1/clip-1004-1011-back%20yard.mp4");
    expect(originalAddress("a1", yard, one, 6, "street")).toBeNull();
  });
});
