import { describe, expect, it } from "vitest";
import type { IncidentItem } from "../app/api";
import { CARD, cards, DAY, lastDay, week, weeks } from "./bands";
import { midnight } from "../app/times";

const now = new Date(2026, 0, 21, 12).getTime() / 1000;
const item = (id: string, started: number, more: Partial<IncidentItem> = {}): IncidentItem => ({ id, title: "", started, ended: started + 60, recent: false, cameras: [], threat: "low", picture: null, summary: "", response: "dismissed", doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], ...more });
const ids = (items: IncidentItem[]) => items.map(({ id }) => id);

describe("the last 24 hours", () => {
  it("has what was going on in them", () => {
    const items = [item("new", now - 60), item("open", now - 2 * DAY, { ended: null }), item("edge", now - DAY - 30), item("old", now - 2 * DAY)];
    expect(ids(lastDay(items, now)).sort()).toEqual(["edge", "new", "open"]);
  });

  it("hangs pictures where they fit, those that need an answer first", () => {
    const x = (at: number) => ((at - (now - DAY)) / DAY) * 700;
    const items = [0, 1, 2, 3, 4, 5].map((index) => item(String(index), now - 600 * (index + 1), { response: index === 5 ? null : "confirmed" }));
    const hung = cards(items, 700, x);
    expect(hung.map(({ item: { id } }) => id)).toContain("5");
    expect(hung.length).toBeLessThan(items.length);
    hung.forEach(({ left }, index) => {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + CARD).toBeLessThanOrEqual(700);
      if (index > 0) expect(left).toBeGreaterThanOrEqual(hung[index - 1].left + CARD);
    });
  });
});

describe("a week", () => {
  const items = [item("today", now - 60), item("late", midnight(now) - 30, { ended: midnight(now) + 60 }), item("old", now - 9 * DAY)];

  it("puts each incident on every day it was going on, today first", () => {
    const days = week(items, 0, now);
    expect(days).toHaveLength(7);
    expect(days[0]).toMatchObject({ date: "2026-01-21", from: midnight(now) });
    expect(ids(days[0].items)).toEqual(["today", "late"]);
    expect(ids(days[1].items)).toEqual(["late"]);
    expect(week(items, 1, now).flatMap((day) => ids(day.items))).toEqual(["old"]);
  });

  it("counts the weeks there are", () => {
    expect(weeks(items, now)).toBe(2);
    expect(weeks([], now)).toBe(1);
  });
});
