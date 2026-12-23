import { describe, expect, it } from "vitest";
import { savedReportDraft } from "./reportDraft";
import { aiNow, deliveryNow, inputOf, problemFrom, problemWith, savedNow, sentNow, toldNow, watchNow, type SecurityDraft } from "./securityDraft";
import type { ReportSettings, SecurityAgent } from "../app/api";

const settings: ReportSettings = {
  ownAi: false,
  aiProvider: "none",
  aiModel: "",
  aiUrl: "",
  aiKeySaved: false,
  instructions: "Write",
  defaultInstructions: "Write",
  gotify: true,
  homeAssistant: false,
  email: false,
  mailHost: "",
  mailPort: 0,
  mailSecurity: "tls",
  mailUsername: "",
  mailPasswordSaved: false,
  mailFrom: "",
  mailTo: "",
  keepDays: 30,
  reviewer: "",
  defaultReviewer: "strong",
  targets: [],
  target: "All cameras",
  minutes: 10,
};
const saved = { instructions: "Judge", defaultInstructions: "Judge", normal: "", defaultNormal: "", report: settings } as unknown as SecurityAgent;
const draft: SecurityDraft = {
  enabled: true,
  analysis: null,
  everyCamera: true,
  chosen: [],
  alerts: true,
  detections: false,
  linkAddress: "",
  ai: { provider: "none", model: "", url: "", key: "", instructions: "Judge", normal: "" },
  report: savedReportDraft(settings),
  home: { url: "", token: "", entities: [], alarm: "", everyCamera: true, chosen: [] },
};
const ollama = { provider: "ollama" as const, model: "eyes", url: "http://o", key: "" };

describe("what each part says it is set to", () => {
  it("names what is watched, and where", () => {
    expect(watchNow(draft, false)).toBe("Paused. Only requests start an incident");
    expect(watchNow({ ...draft, alerts: false }, true)).toBe("Nothing chosen");
    expect(watchNow({ ...draft, everyCamera: false, chosen: ["front_gate", "garage"] }, true)).toBe("Alerts on Front gate and Garage");
    expect(watchNow({ ...draft, everyCamera: false, chosen: ["a", "b", "c"], alerts: false, detections: true }, true)).toBe("Detections on 3 cameras");
  });

  it("names the AI for each step", () => {
    expect(aiNow(draft)).toBe("None. Nothing is assessed");
    expect(aiNow({ ...draft, report: { ...draft.report, ai: ollama, review: true, reviewer: "strong" } })).toBe("No AI while it happens, Ollama eyes writes, strong checks");
    expect(aiNow({ ...draft, ai: { ...draft.ai, ...ollama, model: "" }, report: { ...draft.report, ai: { ...ollama, provider: "none" } } })).toBe("Ollama looks, no AI for reports");
  });

  it("says whose words the AI gets", () => {
    expect(toldNow(draft, saved)).toBe("Ruru’s own words. Add what is normal at home");
    expect(toldNow({ ...draft, report: { ...draft.report, instructions: "Mine" } }, saved)).toBe("Your own instructions");
  });

  it("says where reports go and how many there are", () => {
    expect(deliveryNow({ ...draft, linkAddress: "http://a:8790", report: { ...draft.report, gotify: false } })).toBe("Reports are only saved here");
    expect(deliveryNow({ ...draft, linkAddress: "http://a:8790", report: { ...draft.report, homeAssistant: true, email: true } })).toBe("Reports go to Gotify, Home Assistant and email");
    expect(savedNow(draft, null)).toBe("Kept for 30 days");
    expect(savedNow(draft, [{ finished: true }])).toBe("1 report, kept for 30 days");
    expect(savedNow(draft, [{ finished: true }, { finished: false }])).toBe("Writing one now…");
    expect(sentNow({ ...draft, report: { ...draft.report, email: true } })).toBe("Pictures and details go to Home Assistant, Gotify and email");
  });
});

describe("what stops a save", () => {
  it("is found before asking Ruru", () => {
    expect(problemWith(draft)).toBeNull();
    expect(problemWith({ ...draft, alerts: false })).toMatchObject({ part: "watch", field: "security-alerts" });
    expect(problemWith({ ...draft, report: { ...draft.report, keepDays: "0" } })).toMatchObject({ part: "saved", field: "report-keep" });
  });

  it("leads to the part Ruru's answer is about", () => {
    for (const [message, part] of [
      ["Enter the mail password again. It is needed when you change the mail server.", "delivery"],
      ["Enter from 1 to 10 addresses to send reports to.", "delivery"],
      ["A chosen camera is not valid.", "watch"],
      ["A chosen alarm camera is not valid.", "home"],
      ["Enter the Home Assistant token.", "home"],
      ["Report instructions can have up to 4000 characters.", "told"],
      ["Reports: Enter the AI’s model.", "ai"],
      ["Enter an Ollama URL starting with http:// or https://.", "ai"],
      ["Save your Frigate URL before turning on the security agent.", null],
    ] as const) {
      expect(problemFrom(message).part).toBe(part);
    }
  });
});

describe("what is sent", () => {
  it("has a reviewer only while one is on", () => {
    const report = { ...draft.report, reviewer: " strong " };
    expect(inputOf({ ...draft, report }).report.reviewer).toBe("");
    const input = inputOf({ ...draft, report: { ...report, review: true } });
    expect(input.report.reviewer).toBe("strong");
    expect(input).not.toHaveProperty("everyCamera");
    expect(input.report).not.toHaveProperty("review");
  });
});
