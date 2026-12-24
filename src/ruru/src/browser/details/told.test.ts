import { describe, expect, it } from "vitest";
import type { IncidentAssessment, IncidentDetail, IncidentReport } from "../../app/api";
import { exactClock } from "../../app/times";
import { incidentDetail, incidentItem } from "../../test/incidents";
import { firstOf, picturesIn, stageOf, toldOf, writtenIn } from "./told";

const look = (at: number, more: Partial<IncidentAssessment> = {}): IncidentAssessment => ({ at, threat: "medium", confidence: "medium", title: "", seen: "A person waits", why: "Nobody answers.", model: "m", pictures: ["p0"], ...more }) as IncidentAssessment;
const missed = (at: number) => look(at, { threat: null, confidence: null, seen: "", why: "The server is busy." });
const say = (text: string, ...cites: string[]) => ({ text, cites: cites.map((picture) => ({ picture })) });
const report = (more: Partial<IncidentReport> = {}): IncidentReport => ({ finished: true, threat: "medium", confidence: "high", summary: [say("They wait.", "p0")], observations: [], conclusions: [], uncertainties: [], diagram: null, reviewer: "", corrected: "", why: "", model: "m", ...more });
const told = (more: Partial<IncidentDetail>) => {
  const detail = incidentDetail({ threat: "medium", ...more });
  return toldOf(detail, detail);
};

describe("what the AI thinks", () => {
  it("is the report, once it is finished", () => {
    expect(told({ report: report(), assessments: [look(1010)] })).toMatchObject({ stage: "done", threat: "medium", confidence: "high", from: "report", note: null, problem: null, statements: [{ text: "They wait." }] });
  });

  it("is what is written so far, or the last look until then", () => {
    const doing = { what: "writing" as const, since: 1070, pictures: 2 };
    expect(told({ doing, report: report({ finished: false, threat: null }), assessments: [look(1010)] })).toMatchObject({ stage: "writing", confidence: "medium", from: "report", note: "Not finished yet" });
    expect(told({ doing, report: report({ finished: false, summary: [] }), assessments: [look(1010)] })).toMatchObject({ from: "look", note: `As the AI saw it at ${exactClock(1010)}`, statements: [{ text: "A person waits. Nobody answers.", cites: [{ picture: "p0" }] }] });
  });

  it("never makes an incident that was not assessed look safe", () => {
    const failed = told({ threat: null, report: report({ threat: null, why: "The AI did not answer.", summary: [say("Fine.")] }), assessments: [look(1010, { threat: "none" })] });
    expect(failed).toMatchObject({ stage: "failed", threat: null, confidence: null, from: "look", problem: "Not assessed: The AI did not answer." });
    expect(failed.note).toMatch(/^As the AI saw it at/);
  });

  it("keeps the last answer when a later question failed, and says so", () => {
    expect(told({ ended: null, assessments: [look(1010), missed(1030)] })).toMatchObject({ from: "look", note: `As the AI saw it at ${exactClock(1010)}`, problem: `The AI could not answer at ${exactClock(1030)}: The server is busy.` });
  });

  it("gives the events while there is no answer", () => {
    const events = [{ at: 1000, until: null, camera: "gate", what: "Person" }];
    expect(told({ ended: null, threat: null, events })).toMatchObject({ from: "events", note: "The AI has not answered yet", statements: [{ text: "Person, Gate", cites: [{ event: 0 }] }] });
    expect(told({ threat: null, events })).toMatchObject({ note: "The AI did not look at this" });
    expect(told({ threat: null, events, assessments: [missed(1030)] })).toMatchObject({ note: null, problem: `The AI could not answer at ${exactClock(1030)}: The server is busy.` });
  });

  it("starts with what the list knows", () => {
    expect(toldOf(incidentItem(), null)).toMatchObject({ statements: [{ text: "A person waits, then leaves." }] });
    expect(toldOf(incidentItem({ summary: "" }), null)).toMatchObject({ from: "nothing", statements: [] });
  });
});

describe("a report", () => {
  it("has a stage of its own", () => {
    const at = (more: Partial<IncidentDetail>) => stageOf(incidentDetail(more));
    const half = report({ finished: false });
    expect([at({}), at({ ended: null }), at({ report: half }), at({ report: half, doing: { what: "checking", since: 1, pictures: 1 } })]).toEqual(["none", "none", "waiting", "checking"]);
  });

  it("is folded between sentences only, never inside one", () => {
    const long = (length: number) => say("x".repeat(length));
    expect(firstOf([])).toBe(0);
    expect(firstOf([long(900)])).toBe(1);
    expect(firstOf([long(900), long(10)])).toBe(1);
    expect(firstOf([long(100), long(150), long(40), long(80)])).toBe(3);
    expect(firstOf([long(100), long(150)])).toBe(2);
  });

  it("knows its pictures, and where the words come in", () => {
    const step = { at: 1, actor: null, place: 0, text: "Waits", seen: true, cites: [{ picture: "b" }, { event: 0 }] };
    const whole = report({ observations: [say("Seen", "c", "a")], diagram: { places: [], actors: [], steps: [step] }, summary: [say("They", "a")] });
    expect(picturesIn(whole)).toEqual(["a", "b", "c"]);
    expect([writtenIn(report()), writtenIn(report({ observations: [say("x")] })), writtenIn(report({ conclusions: [say("x")] })), writtenIn(whole)]).toEqual(["summary", "observations", "conclusions", null]);
  });
});
