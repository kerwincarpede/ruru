import { describe, expect, it } from "vitest";
import { footage } from "../../test/incidents";
import { covers, footageAddress, lengthOf, marksOf, originalAddress, pieceAt, spotAt, spotOn, timeOf } from "./footage";

const film = footage([["gate", 1000, 1020], ["gate", 1050, 1060], ["yard", 1004, 1010]], { triggers: [1005, 1030] });

describe("the time in the footage", () => {
  it("is another on the clock, on the camera it is from", () => {
    expect(lengthOf(film)).toBe(36);
    expect(spotAt(film, 0)).toEqual({ at: 1000, camera: "gate" });
    expect(spotAt(film, 19.5)).toEqual({ at: 1019.5, camera: "gate" });
    expect(spotAt(film, 20)).toEqual({ at: 1050, camera: "gate" });
    expect(spotAt(film, 32)).toEqual({ at: 1006, camera: "yard" });
    expect(spotAt(film, 99)).toEqual({ at: 1010, camera: "yard" });
  });

  it("is found again from the clock, on the same camera where it can be", () => {
    for (const time of [0, 12.5, 25, 31]) expect(timeOf(film, spotAt(film, time))).toBeCloseTo(time);
    expect(timeOf(film, { at: 1005, camera: "" })).toBe(5);
    expect(timeOf(film, { at: 1055, camera: "yard" }), "the yard has nothing then").toBe(25);
    expect(timeOf(film, { at: 1024, camera: "gate" }), "the nearest edge of a gap").toBe(20);
    expect(timeOf(film, { at: 5, camera: "gate" })).toBe(0);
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

describe("the bar of the footage", () => {
  it("marks every cut, and the trigger on each camera that saw it", () => {
    const marks = marksOf(film).map(({ at, kind }) => [kind, Math.round(at * 36)]);
    expect(marks).toEqual([["camera", 20], ["camera", 30], ["trigger", 5], ["trigger", 31]]);
  });
});

describe("the files", () => {
  it("are the version that is there, and Frigate's own recording of a part", () => {
    expect(footageAddress("a1", { ...film, number: 4 })).toBe("/files/a1/footage-4.mp4");
    const piece = { ...pieceAt(film, 33), camera: "back yard", from: 1004600, to: 1010100 };
    expect(originalAddress("a1", piece)).toBe("/files/a1/clip-1004-1011-back%20yard.mp4");
  });
});
