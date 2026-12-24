import { describe, expect, it } from "vitest";
import { shareOut, type Room } from "./room";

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
        const { left, inline, glance, cameras: shown } = share(free, cameras);
        expect(left).toBeGreaterThanOrEqual(0);
        if (inline) expect(left).toBeGreaterThanOrEqual(196);
        if (inline) expect(glance).toBe("none");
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

  it("then to what the AI thinks, then to the details", () => {
    expect(share(170, 3).glance).toBe("line");
    expect(share(215, 1).inline).toBe(true);
    expect(share(150, 1).glance).toBe("tall");
    expect(share(150, 1, { glance: false }).glance).toBe("none");
    expect(share(400, 3).inline).toBe(true);
  });

  it("shows many cameras in rows when there is room, larger for larger text", () => {
    expect(share(500, 10)).toMatchObject({ cameras: "wrap", inline: true });
    expect(share(500, 10, { width: 260 }).cameras).toBe("row");
    expect(share(500, 10, { text: 2 }).cameras).toBe("row");
  });
});
