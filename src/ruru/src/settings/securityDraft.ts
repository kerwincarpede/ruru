import type { SecurityAgent, SecurityInput } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { aiInput, providerName, savedDraft, type AiDraft } from "./aiDraft";
import { homeInput, savedHomeDraft, type HomeDraft } from "./homeDraft";
import { modelName, modelProblem } from "./models";
import { reportInput, savedReportDraft, wholeNumber, type ReportDraft } from "./reportDraft";

export interface SecurityDraft {
  enabled: boolean;
  analysis: boolean | null;
  everyCamera: boolean;
  chosen: string[];
  alerts: boolean;
  detections: boolean;
  linkAddress: string;
  ai: AiDraft;
  report: ReportDraft;
  home: HomeDraft;
}

export const PARTS = [
  { part: "watch", title: "What to watch" },
  { part: "home", title: "Home Assistant and the alarm" },
  { part: "ai", title: "The AI" },
  { part: "told", title: "What the AI is told" },
  { part: "delivery", title: "Alerts and reports" },
  { part: "saved", title: "Saved reports" },
  { part: "sent", title: "What is sent where" },
] as const;

export type Part = (typeof PARTS)[number]["part"];

export function draftOf(saved: SecurityAgent): SecurityDraft {
  return {
    enabled: saved.enabled,
    analysis: null,
    everyCamera: saved.cameras.length === 0,
    chosen: saved.cameras,
    alerts: saved.alerts,
    detections: saved.detections,
    linkAddress: saved.linkAddress,
    ai: savedDraft(saved),
    report: savedReportDraft(saved.report),
    home: savedHomeDraft(saved.home),
  };
}

export function inputOf({ everyCamera, chosen, ai, report, home, ...rest }: SecurityDraft): SecurityInput {
  return { ...rest, cameras: everyCamera ? [] : chosen, ai: aiInput(ai), instructions: ai.instructions, normal: ai.normal, report: reportInput(report), home: homeInput(home) };
}

export const reportProvider = ({ ai, report }: SecurityDraft) => (report.ai ?? ai).provider;

export function changed(draft: SecurityDraft, part: Partial<SecurityDraft>, defaultReviewer: string): SecurityDraft {
  const next = { ...draft, ...part };
  if (reportProvider(next) === reportProvider(draft)) return next;
  const reviewer = reportProvider(next) === "claude-code" ? defaultReviewer : "";
  return { ...next, report: { ...next.report, review: reviewer !== "", reviewer } };
}

function pieces(draft: SecurityDraft): Record<"switch" | Exclude<Part, "sent">, unknown> {
  const { ai, report } = draft;
  const { instructions, reviewer, keepDays, gotify, homeAssistant, email, mail, ai: own } = reportInput(report);
  return {
    switch: draft.enabled,
    watch: [draft.analysis, draft.everyCamera || [...draft.chosen].sort(), draft.alerts, draft.detections],
    home: homeInput({ ...draft.home, entities: [...draft.home.entities].sort(), chosen: [...draft.home.chosen].sort() }),
    ai: [aiInput(ai), own, report.review, reviewer],
    told: [ai.instructions, ai.normal, instructions],
    delivery: [draft.linkAddress, gotify, homeAssistant, email, mail],
    saved: keepDays,
  };
}

export function unsavedParts(draft: SecurityDraft, saved: SecurityAgent): (keyof ReturnType<typeof pieces>)[] {
  const [now, before] = [pieces(draft), pieces(draftOf(saved))];
  return (Object.keys(now) as (keyof typeof now)[]).filter((part) => JSON.stringify(now[part]) !== JSON.stringify(before[part]));
}

export interface Problem {
  part: Part | null;
  field?: string;
  message: string;
}

export function problemWith({ everyCamera, chosen, alerts, detections, ai, report, home }: SecurityDraft): Problem | null {
  if (!alerts && !detections) return { part: "watch", field: "security-alerts", message: "Choose Alerts, Detections or both." };
  if (!everyCamera && chosen.length === 0) return { part: "watch", field: "security-every-camera", message: "Choose at least one camera, or All cameras." };
  if (home.url.trim() && home.alarm && !home.everyCamera && home.chosen.length === 0) {
    return { part: "home", field: "home-every-camera", message: "Choose at least one alarm camera, or All cameras." };
  }
  const spaced = [
    { field: "security-ai-model", model: ai.model, used: ai.provider !== "none" },
    { field: "report-ai-model", model: report.ai?.model ?? "", used: report.ai !== null && report.ai.provider !== "none" },
    { field: "reviewer-model", model: report.reviewer, used: report.review },
  ].find(({ model, used }) => used && model.trim() && modelProblem(model, ""));
  if (spaced) return { part: "ai", field: spaced.field, message: "A model’s name has no spaces." };
  if (report.review && !report.reviewer.trim()) return { part: "ai", field: "reviewer-model", message: "Enter the reviewer model, or turn off the second AI." };
  if (wholeNumber(report.keepDays, 1, 365) === null) return { part: "saved", field: "report-keep", message: "Keep reports from 1 to 365 days." };
  return null;
}

const SIGNS: [RegExp, Part][] = [
  [/alarm camera|Home Assistant (address|token|entit|alarm)/i, "home"],
  [/\bmail\b|addresses to send/i, "delivery"],
  [/link address/i, "delivery"],
  [/camera is not valid|Alerts, Detections/i, "watch"],
  [/instructions|normal at home/i, "told"],
  [/\bAI\b|\bmodel\b|\bkey\b|Ollama|reviewer/i, "ai"],
  [/\bdays\b/i, "saved"],
];

export function problemFrom(message: string): Problem {
  return { part: SIGNS.find(([sign]) => sign.test(message))?.[1] ?? null, message };
}

const and = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

export function watchNow({ everyCamera, chosen, alerts, detections }: SecurityDraft, analysis: boolean): string {
  if (!analysis) return "Paused. Only requests start an incident";
  const what = [alerts && "alerts", detections && "detections"].filter((name) => name !== false);
  if (what.length === 0) return "Nothing chosen";
  const where = everyCamera ? "every camera" : chosen.length === 0 ? "no camera" : chosen.length < 3 ? and(chosen.map(cameraLabel)) : `${chosen.length} cameras`;
  const text = `${and(what)} on ${where}`;
  return text[0].toUpperCase() + text.slice(1);
}

export function aiNow(draft: SecurityDraft): string {
  const { ai, report } = draft;
  const writer = report.ai ?? ai;
  const named = ({ provider, model }: { provider: AiDraft["provider"]; model: string }) => (model.trim() ? `${providerName(provider)} ${modelName(provider, model)}` : providerName(provider));
  if (ai.provider === "none" && writer.provider === "none") return "None. Nothing is assessed";
  const looks = ai.provider === "none" ? "No AI while it happens" : report.ai ? `${named(ai)} looks` : `${named(ai)} looks and writes`;
  const writes = report.ai && (writer.provider === "none" ? "no AI for reports" : `${named(writer)} writes`);
  const checks = report.review && writer.provider !== "none" && report.reviewer.trim() && `${modelName(writer.provider, report.reviewer)} checks`;
  return [looks, writes, checks].filter(Boolean).join(", ");
}

export function toldNow({ ai, report }: SecurityDraft, saved: SecurityAgent): string {
  const normal = ai.normal.trim();
  if (normal && ai.normal !== saved.defaultNormal) return `“${normal}”`;
  const own = ai.instructions !== saved.defaultInstructions || report.instructions !== saved.report.defaultInstructions;
  return own ? "Your own instructions" : "Ruru’s own words. Add what is normal at home";
}

export function deliveryNow({ linkAddress, report }: SecurityDraft): string {
  const to = [report.gotify && "Gotify", report.homeAssistant && "Home Assistant", report.email && "email"].filter((name) => name !== false);
  const reports = to.length === 0 ? "Reports are only saved here" : `Reports go to ${and(to)}`;
  return linkAddress.trim() ? reports : `${reports}. No pictures in Gotify`;
}

export function savedNow({ report }: SecurityDraft, reports: { finished: boolean }[] | null): string {
  if (reports?.some(({ finished }) => !finished)) return "Writing one now…";
  const kept = `kept for ${report.keepDays.trim()} days`;
  if (reports === null) return kept[0].toUpperCase() + kept.slice(1);
  return `${reports.length === 0 ? "None yet" : reports.length === 1 ? "1 report" : `${reports.length} reports`}, ${kept}`;
}

export function sentNow(draft: SecurityDraft): string {
  const providers = [...new Set([draft.ai.provider, reportProvider(draft)])].filter((provider) => provider !== "none");
  const to = [...providers.map(providerName), "Home Assistant", "Gotify", ...(draft.report.email ? ["email"] : [])];
  return `Pictures and details go to ${and(to)}`;
}
