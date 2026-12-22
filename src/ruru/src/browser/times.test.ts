import { describe, expect, it } from "vitest";
import { ago, dateValue, dayName, dayOf, exactClock, lasting, midnight, moment, roughly, span } from "./times";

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

describe("an incident's times", () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 0, day, hour, minute, 5).getTime() / 1000;
  const now = at(21, 12);

  it("names today and yesterday, and adds the year of another one", () => {
    expect(moment(at(21, 2, 14), now)).toBe("Today 02:14");
    expect(moment(at(20, 19, 40), now)).toBe("Yesterday 19:40");
    expect(moment(at(3, 8), now)).toBe("3 January 08:00");
    expect(moment(new Date(2025, 11, 31, 23, 5).getTime() / 1000, now)).toBe("31 December 2025 23:05");
  });

  it("names the day once when both ends are on it", () => {
    expect(span(at(21, 2, 14), at(21, 2, 19), now)).toBe("Today 02:14 to 02:19");
    expect(span(at(21, 2, 14), at(21, 2, 14), now)).toBe("Today 02:14");
    expect(span(at(20, 23, 58), at(21, 0, 3), now)).toBe("Yesterday 23:58 to Today 00:03");
  });

  it("names a day alone, and finds where days begin", () => {
    expect(dayName(at(21, 2), now)).toBe("Today");
    expect(dayName(at(3, 8), now)).toBe("3 January");
    expect(midnight(at(21, 2, 14))).toBe(new Date(2026, 0, 21).getTime() / 1000);
    expect(midnight(at(31, 2, 14), 1)).toBe(new Date(2026, 1, 1).getTime() / 1000);
  });

  it("says how long something took, with seconds only while they matter", () => {
    for (const [seconds, said, rough] of [[-3, "0 s", "0 s"], [45, "45 s", "45 s"], [180, "3 min", "3 min"], [200, "3 min 20 s", "3 min"], [640, "10 min", "10 min"], [7200, "2 h", "2 h"], [7500, "2 h 5 min", "2 h 5 min"]] as const) {
      expect(lasting(seconds)).toBe(said);
      expect(roughly(seconds)).toBe(rough);
    }
  });

  it("gives seconds and date fields", () => {
    expect(exactClock(at(3, 8))).toBe("08:00:05");
    expect(dateValue(at(3, 8))).toBe("2026-01-03");
  });
});
