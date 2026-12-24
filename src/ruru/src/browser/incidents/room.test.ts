import { describe, expect, it } from "vitest";
import { fullHeight, shareOut, spreadOut, tall, type Room } from "./room";

const heights = { none: 0, names: 46 };
const share = (free: number, cameras: number, more: { glance?: boolean; width?: number; text?: number } = {}) => {
  const rows = (room: Room) => (room.cameras === "wrap" ? Math.ceil(cameras / room.columns) : 1);
  const taken = (room: Room) => (room.cameras === "row" || room.cameras === "wrap" ? rows(room) * (room.picture + 30) : heights[room.cameras]);
  const { glance = true, width = 430, text = 1 } = more;
  const room = shareOut({ cameras, glance, width, text, left: (next) => free - taken(next) });
  return { ...room, left: free - taken(room) };
};

describe("the space under the picture", () => {
  it("is never given out twice", () => {
    for (let free = 0; free < 700; free += 7)
      for (const cameras of [1, 2, 3, 6, 10]) {
        const { left, cameras: shown } = share(free, cameras);
        expect(left).toBeGreaterThanOrEqual(0);
        if (cameras === 1) expect(shown).toBe("none");
      }
  });

  it("goes to the cameras first, by picture where they fit and by name where not", () => {
    expect(share(20, 3).cameras).toBe("none");
    expect(share(60, 3).cameras).toBe("names");
    expect(share(78, 3)).toMatchObject({ cameras: "row", picture: 48 });
    expect(share(110, 3)).toMatchObject({ cameras: "row", glance: "none" });
    expect(share(110, 3).picture).toBeGreaterThan(58);
  });

  it("measures again when smaller pictures put the names on two lines", () => {
    const taken = ({ cameras, picture }: Room) => (cameras === "row" ? picture + 30 + (picture < 58 ? 15 : 0) : cameras === "names" ? 46 : 0);
    const room = (free: number) => shareOut({ cameras: 5, glance: true, width: 430, text: 1, left: (next) => free - taken(next) });
    expect(room(82).cameras).toBe("names");
    const free = 86;
    expect(taken(room(free))).toBeLessThanOrEqual(free);
    expect(shareOut({ cameras: 3, glance: true, width: 430, text: 1, left: ({ cameras, picture }) => 80 - (cameras === "row" ? picture + 26 + (picture < 56 ? 4 : 0) : 0) })).toMatchObject({ cameras: "row", picture: 50 });
  });

  it("sets the names in the middle of what is left", () => {
    expect(share(66, 3)).toMatchObject({ cameras: "names", space: 10 });
    expect(share(110, 3).space).toBe(0);
  });

  it("gives an alert link its cameras beside the words, or a row of their own", () => {
    expect(spreadOut(1, 834, 1)).toMatchObject({ cameras: "none", own: false });
    expect(spreadOut(3, 639, 1)).toMatchObject({ cameras: "wrap", columns: 3, own: false });
    expect(spreadOut(10, 639, 1)).toMatchObject({ cameras: "wrap", columns: 5, own: true });
    expect(spreadOut(10, 834, 1).own).toBe(false);
    expect(spreadOut(10, 834, 1.25).own).toBe(true);
  });

  it("is one column on an upright tablet, and on a turned one where the details can be read", () => {
    expect([500, 460].map((left) => tall(left, 3, "top", "bottom"))).toEqual([true, false]);
    expect([430, 400].map((left) => tall(left, 3, "side", "left"))).toEqual([true, false]);
    expect(tall(400, 1, "side", "left")).toBe(true);
    expect(tall(600, 1, "side", "bottom")).toBe(false);
    expect(tall(600, 1, "phone", "bottom")).toBe(false);
  });

  it("is the same beside the timeline while the picture is squeezed", () => {
    expect(fullHeight({ width: 800, height: 300 }, "side")).toBe(450);
    expect(fullHeight({ width: 800, height: 450 }, "side")).toBe(450);
    expect(fullHeight({ width: 800, height: 300 }, "top")).toBe(300);
  });

  it("then to what the AI thinks", () => {
    expect(share(170, 3).glance).toBe("line");
    expect(share(150, 1).glance).toBe("tall");
    expect(share(150, 1, { glance: false }).glance).toBe("none");
  });

  it("shows many cameras in rows when there is room, larger for larger text", () => {
    expect(share(500, 10)).toMatchObject({ cameras: "wrap", glance: "tall" });
    expect(share(500, 10, { width: 260 }).cameras).toBe("row");
    expect(share(500, 10, { text: 2 }).cameras).toBe("row");
  });
});
