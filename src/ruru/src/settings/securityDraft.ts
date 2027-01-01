import type { SecurityAgent, SecurityInput } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { aiInput, providerName, savedDraft, type AiChoice, type AiDraft } from "./aiDraft";
import { onto, same, type Edits } from "./edits";
import { homeInput, savedHomeDraft, type HomeDraft } from "./homeDraft";
import { modelProblem } from "./models";
import { reportInput, savedReportDraft, wholeNumber, type ReportDraft } from "./reportDraft";

export interface SecurityDraft {
  enabled: boolean;
  analysis: boolean | null;
  everyCamera: boolean;
  chosen: string[];
  alerts: boolean;
  detections: boolean;
  before: string;
  linkAddress: string;
  ai: AiDraft;
  report: ReportDraft;
  home: HomeDraft;
}

export const SHOWN_PARTS = [
  { part: "ai", title: "Looks while it happens" },
  { part: "reports", title: "Reports" },
  { part: "normal", title: "What is normal at home" },
  { part: "before", title: "Seconds before the trigger" },
  { part: "keep", title: "Days to keep" },
] as const;

export const FOLDS = [
  { part: "watch", title: "What to watch" },
  { part: "home", title: "Home Assistant and the alarm" },
  { part: "delivery", title: "Alerts and reports" },
  { part: "told", title: "What the AI is told" },
  { part: "saved", title: "Saved reports" },
  { part: "sent", title: "What is sent where" },
] as const;

export const PARTS = [...SHOWN_PARTS, ...FOLDS];

export type FoldPart = (typeof FOLDS)[number]["part"];

export type Part = (typeof PARTS)[number]["part"];

export function draftOf(saved: SecurityAgent): SecurityDraft {
  return {
    enabled: saved.enabled,
    analysis: null,
    everyCamera: saved.cameras.length === 0,
    chosen: saved.cameras,
    alerts: saved.alerts,
    detections: saved.detections,
    before: String(saved.before),
    linkAddress: saved.linkAddress,
    ai: savedDraft(saved),
    report: savedReportDraft(saved.report),
    home: savedHomeDraft(saved.home),
  };
}

function partsOf({ everyCamera, chosen, ai, report, home, ...rest }: SecurityDraft) {
  const { instructions, normal, ...live } = ai;
  const { ai: own, instructions: reportInstructions, mail, review, reviewer, ...delivery } = report;
  const { from, to, ...account } = mail;
  const { url, token, entities, alarm } = home;
  return {
    ...rest,
    watched: { everyCamera, chosen },
    live,
    instructions,
    normal,
    own,
    reportInstructions,
    ...delivery,
    account,
    from,
    to,
    second: { review, reviewer },
    signIn: { url, token },
    entities,
    alarm,
    guarded: { everyCamera: home.everyCamera, chosen: home.chosen },
  };
}

function draftFrom({ watched, live, instructions, normal, own, reportInstructions, gotify, homeAssistant, email, keepDays, account, from, to, second, signIn, entities, alarm, guarded, ...rest }: ReturnType<typeof partsOf>): SecurityDraft {
  return {
    ...rest,
    ...watched,
    ai: { ...live, instructions, normal },
    report: { ai: own, instructions: reportInstructions, gotify, homeAssistant, email, mail: { ...account, from, to }, keepDays, ...second },
    home: { ...signIn, entities, alarm, ...guarded },
  };
}

function unchangedParts(next: SecurityDraft, before: SecurityDraft): SecurityDraft {
  const { ai, report, home } = before;
  return { ...next, ai: same(next.ai, ai) ? ai : next.ai, report: same(next.report, report) ? report : next.report, home: same(next.home, home) ? home : next.home };
}

export function ontoSaved({ draft, from }: Edits<SecurityDraft>, saved: SecurityDraft): Edits<SecurityDraft> {
  const newest = partsOf(saved);
  const next = onto({ draft: partsOf(draft), from: partsOf(from) }, newest);
  const writer = (next.draft.own ?? next.draft.live).provider;
  if (writer !== reportProvider(draft)) {
    const known = writer === reportProvider(saved) ? newest.second : { review: false, reviewer: "" };
    next.draft.second = next.from.second = known;
  } else if (writer !== reportProvider(saved)) {
    next.draft.second = partsOf(draft).second;
  }
  return { draft: unchangedParts(draftFrom(next.draft), draft), from: draftFrom(next.from) };
}

export const settingsOf = (agent: SecurityAgent) => JSON.stringify([draftOf(agent), agent.aiKeySaved, agent.report.aiKeySaved, agent.report.mailPasswordSaved, agent.home.tokenSaved, agent.defaultInstructions, agent.defaultNormal, agent.report.defaultInstructions, agent.report.defaultReviewer]);

export function inputOf({ everyCamera, chosen, before, ai, report, home, ...rest }: SecurityDraft): SecurityInput {
  return { ...rest, cameras: everyCamera ? [] : chosen, before: beforeOf(before) ?? 0, ai: aiInput(ai), instructions: ai.instructions, normal: ai.normal, report: reportInput(report), home: homeInput(home) };
}

const beforeOf = (text: string) => wholeNumber(text, 0, 60);

export const reportProvider = ({ ai, report }: SecurityDraft) => (report.ai ?? ai).provider;

export function changed(draft: SecurityDraft, part: Partial<SecurityDraft>, defaultReviewer: string): SecurityDraft {
  const next = { ...draft, ...part };
  if (reportProvider(next) === reportProvider(draft)) return next;
  const reviewer = reportProvider(next) === "claude-code" ? defaultReviewer : "";
  return { ...next, report: { ...next.report, review: reviewer !== "", reviewer } };
}

function pieces(draft: SecurityDraft): Record<"switch" | Exclude<Part, "sent" | "saved">, unknown> {
  const { ai, report } = draft;
  const { instructions, reviewer, keepDays, gotify, homeAssistant, email, mail, ai: own } = reportInput(report);
  return {
    switch: draft.enabled,
    watch: [draft.analysis, draft.everyCamera || [...draft.chosen].sort(), draft.alerts, draft.detections],
    home: [homeInput({ ...draft.home, entities: [...draft.home.entities].sort(), chosen: [...draft.home.chosen].sort() }), draft.home.everyCamera],
    ai: aiInput(ai),
    reports: [own, report.review, reviewer],
    normal: ai.normal,
    told: [ai.instructions, instructions],
    delivery: [draft.linkAddress, gotify, homeAssistant, email, mail],
    before: beforeOf(draft.before) ?? draft.before,
    keep: keepDays,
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

export function problemWith({ everyCamera, chosen, alerts, detections, before, ai, report, home }: SecurityDraft): Problem | null {
  if (!alerts && !detections) return { part: "watch", field: "security-alerts", message: "Choose Alerts, Detections or both." };
  if (!everyCamera && chosen.length === 0) return { part: "watch", field: "security-every-camera", message: "Choose at least one camera, or All cameras." };
  if (home.url.trim() && home.alarm && !home.everyCamera && home.chosen.length === 0) {
    return { part: "home", field: "home-every-camera", message: "Choose at least one alarm camera, or All cameras." };
  }
  const spaced = [
    { part: "ai" as const, field: "security-ai-model", model: ai.model, used: ai.provider !== "none" },
    { part: "reports" as const, field: "report-ai-model", model: report.ai?.model ?? "", used: report.ai !== null && report.ai.provider !== "none" },
    { part: "reports" as const, field: "reviewer-model", model: report.reviewer, used: report.review },
  ].find(({ model, used }) => used && model.trim() && modelProblem(model, ""));
  if (spaced) return { part: spaced.part, field: spaced.field, message: "A model’s name has no spaces." };
  if (report.review && !report.reviewer.trim()) return { part: "reports", field: "reviewer-model", message: "Enter the reviewer model, or turn off the second AI." };
  if (beforeOf(before) === null) return { part: "before", field: "security-before", message: "Start from 0 to 60 seconds before the trigger." };
  if (wholeNumber(report.keepDays, 1, 365) === null) return { part: "keep", field: "report-keep", message: "Keep reports from 1 to 365 days." };
  return null;
}

const SIGNS: [RegExp, Part, string?][] = [
  [/alarm camera/i, "home", "home-every-camera"],
  [/Home Assistant address/i, "home", "home-url"],
  [/Home Assistant token/i, "home", "home-token"],
  [/Home Assistant (entit|alarm)/i, "home"],
  [/addresses to send/i, "delivery", "mail-to"],
  [/mail password|mail account/i, "delivery", "mail-password"],
  [/mail server.s port/i, "delivery", "mail-port"],
  [/TLS or STARTTLS/i, "delivery", "mail-security"],
  [/mail server/i, "delivery", "mail-host"],
  [/\bmail\b/i, "delivery"],
  [/link address/i, "delivery", "security-link-address"],
  [/Alerts, Detections/i, "watch", "security-alerts"],
  [/camera is not valid/i, "watch"],
  [/normal at home/i, "normal", "security-normal"],
  [/instructions/i, "told"],
  [/reviewer/i, "reports", "reviewer-model"],
  [/AI for reports/i, "reports", "report-ai"],
  [/before the trigger/i, "before", "security-before"],
  [/\bdays\b/i, "keep", "report-keep"],
];

const AI_SIGNS: [RegExp, (choice: AiChoice, keySaved: boolean) => boolean, string][] = [
  [/Ollama URL/i, ({ provider, url }) => provider === "ollama" && !/^https?:\/\/./.test(url.trim()), "url"],
  [/\bmodel\b/i, ({ provider, model }) => provider !== "none" && !model.trim(), "model"],
  [/API key/i, ({ provider, key }, keySaved) => (provider === "openai" || provider === "openrouter") && !key && !keySaved, "key"],
];

function aiProblem(message: string, { ai, report }: SecurityDraft, saved?: SecurityAgent): Problem | null {
  const sign = AI_SIGNS.find(([words]) => words.test(message));
  const forReports = /^Reports:\s*/i.test(message);
  if (!sign) return /\bAI\b|\bmodel\b|\bkey\b|Ollama/i.test(message) ? { part: forReports ? "reports" : "ai", message } : null;
  const [, lacks, field] = sign;
  if (forReports) return { part: "reports", field: `report-ai-${field}`, message };
  const liveSaved = Boolean(saved && saved.aiKeySaved && ai.provider === saved.aiProvider);
  const reportSaved = Boolean(saved && saved.report.aiKeySaved && report.ai?.provider === saved.report.aiProvider);
  const [live, own] = [lacks(ai, liveSaved), report.ai !== null && lacks(report.ai, reportSaved)];
  if (own && !live) return { part: "reports", field: `report-ai-${field}`, message };
  return live && !own ? { part: "ai", field: `security-ai-${field}`, message } : { part: "ai", message };
}

export function problemFrom(message: string, draft: SecurityDraft, saved?: SecurityAgent): Problem {
  const known = SIGNS.find(([sign]) => sign.test(message));
  if (known) return { part: known[1], field: known[2], message };
  return aiProblem(message, draft, saved) ?? { part: null, message };
}

const and = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

export function watchNow({ everyCamera, chosen, alerts, detections, home }: SecurityDraft, analysis: boolean): string {
  if (!analysis) return home.alarm ? "Paused. Only requests and checks for the alarm run" : "Paused. Only requests start an incident";
  const what = [alerts && "alerts", detections && "detections"].filter((name) => name !== false);
  if (what.length === 0) return "Nothing chosen";
  const where = everyCamera ? "every camera" : chosen.length === 0 ? "no camera" : chosen.length < 3 ? and(chosen.map(cameraLabel)) : `${chosen.length} cameras`;
  const text = `${and(what)} on ${where}`;
  return text[0].toUpperCase() + text.slice(1);
}

export function toldNow({ ai, report }: SecurityDraft, saved: SecurityAgent): string {
  const own = ai.instructions !== saved.defaultInstructions || report.instructions !== saved.report.defaultInstructions;
  return own ? "Your own instructions" : "Ruru’s own instructions";
}

export function deliveryNow({ linkAddress, report }: SecurityDraft): string {
  const to = [report.gotify && "Gotify", report.homeAssistant && "Home Assistant", report.email && "email"].filter((name) => name !== false);
  const reports = to.length === 0 ? "Reports are only saved here" : `Reports go to ${and(to)}`;
  return linkAddress.trim() ? reports : `${reports}. No pictures in Gotify`;
}

export function savedNow(reports: { finished: boolean }[] | null): string {
  if (reports === null) return "Read them, or make one now";
  if (reports.some(({ finished }) => !finished)) return "Writing one now…";
  if (reports.length === 0) return "None yet";
  return reports.length === 1 ? "1 report" : `${reports.length} reports`;
}

export function sentNow(draft: SecurityDraft): string {
  const providers = [...new Set([draft.ai.provider, reportProvider(draft)])].filter((provider) => provider !== "none");
  const to = [...providers.map(providerName), "Home Assistant", "Gotify", ...(draft.report.email ? ["email"] : [])];
  return `Pictures and details go to ${and(to)}`;
}
