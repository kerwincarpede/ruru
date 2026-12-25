import { describe, expect, it } from "vitest";
import type { IncidentDetail, IncidentReport } from "../app/api";
import { news, pending, progress, some, unfinished } from "./following";

const report: IncidentReport = { finished: false, threat: null, confidence: null, summary: [], observations: [], conclusions: [], uncertainties: [], diagram: null, reviewer: "", corrected: "", why: "", model: "" };
const open: IncidentDetail = { id: "1-a", title: "Person at the gate", started: 1000, ended: null, recent: false, cameras: [], threat: null, picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], pictures: [], events: [{ at: 1000, until: null, camera: "gate", what: "Person" }], assessments: [], responses: [], report: null, footage: null, video: null, edit: null };
const done = { ...open, ended: 1200, report: { ...report, finished: true } };

describe("what Ruru is doing", () => {
  const says = (incident: IncidentDetail) => progress(incident, 1100);

  it("says what is under way", () => {
    const doing = (what: "pictures" | "looking" | "events" | "writing", pictures = 0) => says({ ...open, doing: { what, since: 1090, pictures } })?.text;
    expect(doing("pictures")).toBe("Getting pictures from Frigate…");
    expect(doing("looking", 1)).toBe("The AI is looking at 1 picture…");
    expect(doing("events")).toMatch(/^It is over/);
    expect(doing("writing", 6)).toBe("Writing the report from 6 pictures…");
  });

  it("says what it waits for otherwise, and nothing once it is done", () => {
    expect(says(open)).toEqual({ text: "Watching. The AI looks again when something changes.", busy: false });
    expect(says({ ...open, events: [{ ...open.events[0], until: 1060 }] })?.text).toMatch(/^Quiet for 40 s\./);
    expect(says({ ...open, ended: 1090, report })?.text).toBe("It is over. The report comes next.");
    expect(says(done)).toBeNull();
    expect([unfinished(open), unfinished({ ...open, ended: 1090, report }), unfinished(done)]).toEqual([true, true, false]);
  });

  it("waits for no report once an unconfirmed one ended", () => {
    const quiet = { ...open, ended: 1090 };
    expect([unfinished(quiet), says(quiet)]).toEqual([false, null]);
    expect(news(open, quiet)).toBe("It is over. There is no report.");
  });

  it("tells one without an answer yet from one that got none", () => {
    expect([pending(open), pending({ ...open, threat: "low" }), pending(done)]).toEqual([true, false, false]);
    const writing = { ...done, threat: null };
    expect([pending(writing), pending({ ...writing, doing: { what: "writing", since: 1090, pictures: 2 } })]).toEqual([false, true]);
    expect(some(2)).toBe("2 pictures");
  });

  it("tells what is new, the most important first", () => {
    const picture = { token: "a", camera: "gate", at: 1010 };
    expect(news(open, open)).toBeNull();
    expect(news(open, { ...open, pictures: [picture] })).toBe("A new picture.");
    expect(news(open, { ...open, pictures: [picture, picture] })).toBe("2 new pictures.");
    expect(news(open, { ...open, pictures: [picture], threat: "high" })).toBe("High threat. Person at the gate");
    expect(news(open, { ...done, threat: "high" })).toBe("The report is finished.");
  });
});
