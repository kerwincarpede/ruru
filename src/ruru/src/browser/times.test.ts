import { describe, expect, it } from "vitest";
import { ago, dayOf } from "./times";

const HOUR = 3600;

describe("ago", () => {
  it("counts in the largest unit that fits", () => {
    const now = 1_000_000_000;
    // A server whose clock is a little ahead is still "just now".
    for (const [before, said] of [[-20, "just now"], [59, "just now"], [60, "1 minute ago"], [HOUR - 1, "59 minutes ago"], [HOUR, "1 hour ago"], [23 * HOUR, "23 hours ago"], [24 * HOUR, "yesterday"], [72 * HOUR, "3 days ago"]] as const) {
      expect(ago(now - before, now)).toBe(said);
    }
  });
});

describe("dayOf", () => {
  it("names the day", () => {
    expect(dayOf(new Date(2026, 0, 21, 12).getTime() / 1000)).toBe("21 January");
  });
});
