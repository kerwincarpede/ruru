import { describe, expect, it } from "vitest";
import { cutRow, LEAST_PICTURE, pictureHeight } from "./whole";

describe("the picture of a live alarm on a phone", () => {
  it("keeps its shape when what the AI says fits under it", () => {
    expect(pictureHeight(220, { top: 300, bottom: 380 }, 400)).toBe(220);
  });

  it("gives up what is missing", () => {
    expect(pictureHeight(220, { top: 350, bottom: 430 }, 400)).toBe(190);
  });

  it("reaches down to the answers when even its smallest leaves too little room", () => {
    expect(pictureHeight(220, { top: 450, bottom: 530 }, 400)).toBe(170);
    expect(pictureHeight(220, { top: 520, bottom: 600 }, 400)).toBe(LEAST_PICTURE);
  });
});

describe("what happened, under a live alarm", () => {
  const rows = [
    { top: 300, bottom: 340 },
    { top: 341, bottom: 380 },
  ];

  it("starts below the answers with the row they would cut or fade", () => {
    expect(cutRow(rows, 360, 370)).toEqual({ index: 1, by: 29 });
    expect(cutRow(rows, 340, 350)).toEqual({ index: 1, by: 9 });
  });

  it("stays when a row ends where they begin", () => {
    expect(cutRow(rows, 379.6, 390)).toBeNull();
    expect(cutRow(rows, 330, 341)).toEqual({ index: 0, by: 41 });
  });
});
