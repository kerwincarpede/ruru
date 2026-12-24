import { describe, expect, it, vi } from "vitest";
import { incidentDetail } from "../../test/incidents";
import { tellDay, type DayStory } from "./day";
import { tellIncident } from "./model";
import { readDay, readIncident, shortDate } from "./reading";
import { busy, picture, report, said, seen, START } from "../../test/activity";

describe("the diagram in words", () => {
  it("tells an incident in order, with its times", () => {
    const detail = busy(2, 1);
    const lines = readIncident(tellIncident(detail, detail, START + 900));
    expect(lines[0]).toEqual({ time: "14:00:00", text: "The alarm went off: Gate beam" });
    expect(lines.map(({ text }) => text)).toEqual(expect.arrayContaining(["Camera 1: Person, 30 s, 1 picture", "The AI looked: Low threat", "Answer: All fine", "The report uses Camera 1", "From the report: It began"]));
    expect(lines.find(({ text }) => text.startsWith("Report:"))).toEqual({ time: "Time not recorded", text: "Report: Low threat. A person waited." });
  });

  it("says what is not known", () => {
    const detail = incidentDetail({ started: START, ended: START + 60, startedBy: { kind: "alarm", camera: null, mode: "away", sensors: null }, alarms: [{ at: START, mode: "away", sensors: null }], pictures: [picture("front_door", START + 3)], events: [seen("front_door", START + 2, null)], report: report({ finished: false, summary: [said("")] }), response: "confirmed" });
    const lines = readIncident(tellIncident(detail, detail, START + 900));
    expect(lines[0].text).toBe("The alarm went off");
    expect(lines.map(({ text }) => text)).toEqual(expect.arrayContaining(["Front door: Person, end not recorded, 1 picture", "The report is being written"]));
    expect(lines.at(-1)).toEqual({ time: "Time not recorded", text: "Answer: Real concern" });
  });

  it("says there is no answer, and who asked", () => {
    const later = incidentDetail({ started: START, ended: START + 60, alarms: [{ at: START + 20, mode: "away", sensors: [] }] });
    expect(readIncident(tellIncident(later, later, START + 900)).map(({ text }) => text)).toEqual(expect.arrayContaining(["Started by a camera: Front door", "The alarm went off as well: Sensor not known", "No answer yet"]));
    const asked = incidentDetail({ started: START, ended: START + 60, startedBy: { kind: "recent", camera: null, mode: null, sensors: [] } });
    expect(readIncident(tellIncident(asked, asked, START + 900))[0]).toEqual({ time: null, text: "Asked for: Recent events" });
  });

  it("tells a day, one line for each incident", () => {
    const detail = busy(2, 1);
    const lines = readDay(tellDay([detail], () => detail, START + 900) as DayStory);
    expect(lines).toEqual([{ time: "14:00", text: "Person at the gate. Alarm: Gate beam. Cameras: Camera 1, Camera 2. Low threat. All fine." }]);
  });
});

describe("a short date", () => {
  it("is today, yesterday or the day", () => {
    vi.useFakeTimers({ now: (START + 3600) * 1000 });
    expect(shortDate(START)).toBe("Today");
    expect(shortDate(START - 86_400)).toBe("Yesterday");
    expect(shortDate(START - 5 * 86_400)).toBe("Tue 15 Dec");
    expect(shortDate(START)).toBe("Today");
    vi.setSystemTime((START + 86_400) * 1000);
    expect(shortDate(START)).toBe("Yesterday");
    vi.useRealTimers();
  });
});
