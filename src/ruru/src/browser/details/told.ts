import type { Assessment, Cite, IncidentAssessment, IncidentDetail, IncidentItem, IncidentReport, Statement } from "../../app/api";
import { exactClock } from "../../app/times";
import { unfinished } from "../following";
import { eventText } from "../incidentData";

const PANEL = 300;

export type Stage = "none" | "waiting" | "writing" | "checking" | "failed" | "done";

export interface Told {
  stage: Stage;
  threat: Assessment["threat"];
  confidence: Assessment["confidence"];
  statements: Statement[];
  from: "report" | "look" | "events" | "nothing";
  note: string | null;
  problem: string | null;
}

export const SURE: Record<NonNullable<Assessment["confidence"]>, string> = { low: "Not sure", medium: "Fairly sure", high: "Sure" };

const picturesOf = (tokens: string[]): Cite[] => tokens.map((picture) => ({ picture }));

export function stageOf({ ended, doing, report }: IncidentDetail): Stage {
  if (report?.finished) return report.threat === null ? "failed" : "done";
  if (doing?.what === "checking" || doing?.what === "writing") return doing.what;
  return report && ended !== null ? "waiting" : "none";
}

export function lookText({ seen, why }: IncidentAssessment): string {
  return [seen, why].map((text) => text.trim()).filter(Boolean).map((text) => (/[.!?…]$/.test(text) ? text : `${text}.`)).join(" ");
}

export function eventStatements({ events }: IncidentDetail): Statement[] {
  return events.map((event, index) => ({ text: eventText(event), cites: [{ event: index }] }));
}

export function toldOf(item: IncidentItem, detail: IncidentDetail | null): Told {
  const base: Told = { stage: "none", threat: item.threat, confidence: null, statements: [], from: "nothing", note: null, problem: null };
  if (!detail) return item.summary ? { ...base, statements: [{ text: item.summary, cites: [] }], from: "look" } : base;
  const { assessments, report, ended } = detail;
  const stage = stageOf(detail);
  if (stage === "done" && report) return { ...base, stage, confidence: report.confidence, statements: report.summary, from: "report" };
  const last = assessments.at(-1);
  const look = assessments.findLast(({ threat }) => threat !== null);
  const missed = last && last.threat === null ? `The AI could not answer at ${exactClock(last.at)}: ${last.why}` : null;
  const problem = stage === "failed" && report ? `Not assessed: ${report.why}` : missed;
  if (report && stage !== "failed" && report.summary.length > 0) return { ...base, stage, confidence: item.threat && (look?.confidence ?? null), statements: report.summary, from: "report", note: "Not finished yet" };
  if (look) {
    const over = !unfinished(detail) && stage !== "failed" && !missed;
    const seen = `As the AI saw it at ${exactClock(look.at)}`;
    return { ...base, stage, confidence: item.threat && look.confidence, statements: [{ text: lookText(look), cites: picturesOf(look.pictures) }], from: "look", note: over ? null : seen, problem };
  }
  const waits = ended === null || unfinished(detail);
  return { ...base, stage, statements: eventStatements(detail), from: "events", note: missed || stage === "failed" ? null : waits ? "The AI has not answered yet" : "The AI did not look at this", problem };
}

export function firstOf(statements: Statement[], most = PANEL): number {
  let length = 0;
  const past = statements.findIndex(({ text }, index) => {
    length += text.length;
    return index > 0 && length > most;
  });
  return past < 0 ? statements.length : past;
}

export function picturesIn({ summary, observations, conclusions, diagram }: IncidentReport): string[] {
  const all = [...summary, ...(diagram?.steps ?? []), ...observations, ...conclusions].flatMap(({ cites }) => cites);
  return [...new Set(all.flatMap((cite) => ("picture" in cite ? [cite.picture] : [])))];
}

export function writtenIn({ observations, conclusions, uncertainties, diagram }: IncidentReport): "summary" | "observations" | "conclusions" | null {
  if (uncertainties.length > 0 || diagram) return null;
  if (conclusions.length > 0) return "conclusions";
  if (observations.length > 0) return "observations";
  return "summary";
}
