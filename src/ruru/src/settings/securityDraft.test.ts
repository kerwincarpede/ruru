import { describe, expect, it } from "vitest";
import { unedited } from "./edits";
import { savedReportDraft } from "./reportDraft";
import { changed, deliveryNow, draftOf, inputOf, ontoSaved, problemFrom, problemWith, savedNow, sentNow, toldNow, unsavedParts, watchNow, type SecurityDraft } from "./securityDraft";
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
const saved: SecurityAgent = {
  supported: true,
  enabled: true,
  running: true,
  connected: true,
  message: null,
  analysis: true,
  cameras: [],
  gone: [],
  alerts: true,
  detections: false,
  before: 5,
  linkAddress: "",
  aiProvider: "none",
  aiModel: "",
  aiUrl: "",
  aiKeySaved: false,
  instructions: "Judge",
  defaultInstructions: "Judge",
  normal: "",
  defaultNormal: "",
  assessments: 0,
  assessmentLimit: 60,
  report: settings,
  home: { url: "", tokenSaved: false, entities: [], alarm: "", cameras: [], checks: 0, checkLimit: 60 },
};
const draft: SecurityDraft = {
  enabled: true,
  analysis: null,
  everyCamera: true,
  chosen: [],
  alerts: true,
  detections: false,
  before: "5",
  linkAddress: "",
  ai: { provider: "none", model: "", url: "", key: "", instructions: "Judge", normal: "" },
  report: savedReportDraft(settings),
  home: { url: "", token: "", entities: [], alarm: "", everyCamera: true, chosen: [] },
};
const ollama = { provider: "ollama" as const, model: "eyes", url: "http://o", key: "" };

describe("what each part says it is set to", () => {
  it("names what is watched, and where", () => {
    expect(watchNow(draft, false)).toBe("Paused. Only requests start an incident");
    expect(watchNow({ ...draft, home: { ...draft.home, alarm: "alarm_control_panel.home" } }, false)).toBe("Paused. Only requests and checks for the alarm run");
    expect(watchNow({ ...draft, alerts: false }, true)).toBe("Nothing chosen");
    expect(watchNow({ ...draft, everyCamera: false, chosen: ["front_gate", "garage"] }, true)).toBe("Alerts on Front gate and Garage");
    expect(watchNow({ ...draft, everyCamera: false, chosen: ["a", "b", "c"], alerts: false, detections: true }, true)).toBe("Detections on 3 cameras");
  });

  it("says whose words the AI gets", () => {
    expect(toldNow(draft, saved)).toBe("Ruru’s own instructions");
    expect(toldNow({ ...draft, report: { ...draft.report, instructions: "Mine" } }, saved)).toBe("Your own instructions");
  });

  it("says where reports go and how many there are", () => {
    expect(deliveryNow({ ...draft, linkAddress: "http://a:8790", report: { ...draft.report, gotify: false } })).toBe("Reports are only saved here");
    expect(deliveryNow({ ...draft, linkAddress: "http://a:8790", report: { ...draft.report, homeAssistant: true, email: true } })).toBe("Reports go to Gotify, Home Assistant and email");
    expect(savedNow(null)).toBe("Read them, or make one now");
    expect(savedNow([])).toBe("None yet");
    expect(savedNow([{ finished: true }])).toBe("1 report");
    expect(savedNow([{ finished: true }, { finished: false }])).toBe("Writing one now…");
    expect(sentNow({ ...draft, report: { ...draft.report, email: true } })).toBe("Pictures and details go to Home Assistant, Gotify and email");
  });
});

describe("what stops a save", () => {
  it("is found before asking Ruru", () => {
    expect(problemWith(draft)).toBeNull();
    expect(problemWith({ ...draft, alerts: false })).toMatchObject({ part: "watch", field: "security-alerts" });
    for (const before of ["", "-1", "61", "2.5"]) expect(problemWith({ ...draft, before })).toMatchObject({ part: "before", field: "security-before" });
    expect(problemWith({ ...draft, before: "0" })).toBeNull();
    expect(problemWith({ ...draft, report: { ...draft.report, keepDays: "0" } })).toMatchObject({ part: "keep", field: "report-keep" });
  });

  it("leads to the part and the field Ruru's answer is about", () => {
    const live = { ...draft, ai: { ...draft.ai, ...ollama } };
    for (const [message, part, field] of [
      ["Enter the mail password again. It is needed when you change the mail server.", "delivery", "mail-password"],
      ["Enter from 1 to 10 addresses to send reports to.", "delivery", "mail-to"],
      ["A chosen camera is not valid.", "watch", undefined],
      ["A chosen alarm camera is not valid.", "home", "home-every-camera"],
      ["Enter the Home Assistant token.", "home", "home-token"],
      ["Report instructions can have up to 4000 characters.", "told", undefined],
      ["What is normal at home can have up to 4000 characters.", "normal", "security-normal"],
      ["Start from 0 to 60 seconds before the trigger.", "before", "security-before"],
      ["Keep reports from 1 to 365 days.", "keep", "report-keep"],
      ["Enter an Ollama URL starting with http:// or https://.", "ai", undefined],
      ["Save your Frigate URL before turning on the security agent.", null, undefined],
    ] as const) {
      expect(problemFrom(message, live)).toEqual({ part, field, message });
    }
  });

  it("points at the AI that lacks it, for looking or for reports", () => {
    const url = "Enter an Ollama URL starting with http:// or https://.";
    expect(problemFrom(url, { ...draft, ai: { ...draft.ai, ...ollama, url: "" } })).toMatchObject({ part: "ai", field: "security-ai-url" });
    expect(problemFrom(url, { ...draft, report: { ...draft.report, ai: { ...ollama, url: "o" } } })).toMatchObject({ part: "reports", field: "report-ai-url" });
    expect(problemFrom("Enter the AI’s model.", { ...draft, report: { ...draft.report, ai: { ...ollama, model: "" } } })).toMatchObject({ part: "reports", field: "report-ai-model" });
    const openai = { provider: "openai" as const, model: "gpt-4o", url: "", key: "" };
    const withKeys: SecurityAgent = { ...saved, aiProvider: "openai", aiKeySaved: true, report: { ...settings, ownAi: true, aiProvider: "openai", aiKeySaved: true } };
    expect(problemFrom("Reports: Enter the AI’s API key.", { ...draft, ai: { ...draft.ai, ...openai }, report: { ...draft.report, ai: openai } }, withKeys)).toMatchObject({ part: "reports", field: "report-ai-key" });
    expect(problemFrom("Enter the AI’s API key.", { ...draft, ai: { ...draft.ai, ...openai }, report: { ...draft.report, ai: openai } }, { ...withKeys, aiKeySaved: false })).toMatchObject({ part: "ai", field: "security-ai-key" });
  });

  it("treats unticking All cameras under Alarm cameras as unsaved", () => {
    const withHome: SecurityAgent = {
      ...saved,
      home: { url: "http://ha:8123", tokenSaved: true, entities: [], alarm: "alarm_control_panel.home", cameras: [], checks: 0, checkLimit: 60 },
    };
    const edited = draftOf(withHome);
    edited.home.everyCamera = false;
    expect(unsavedParts(edited, withHome)).toEqual(["home"]);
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

describe("a draft onto newer settings", () => {
  const withAi = (provider: "claude-code" | "openai", reviewer: string): SecurityDraft => ({ ...draft, ai: { ...draft.ai, provider, model: "eyes" }, report: { ...draft.report, review: reviewer !== "", reviewer } });
  const edited = (from: SecurityDraft, part: Partial<SecurityDraft>) => ({ ...unedited(from), draft: changed(from, part, "strong") });

  it("returns the same draft when nothing changed", () => {
    const { draft: now } = ontoSaved(unedited(draft), draft);
    expect(now).toEqual(draft);
    expect(now.ai).toBe(draft.ai);
  });

  it("keeps the mail account whole, and takes the addresses from the newest", () => {
    const mail = { ...draft.report.mail, host: "mine", password: "typed" };
    const newest = { ...draft, report: { ...draft.report, mail: { ...draft.report.mail, host: "theirs", port: "25", to: "them@b" } } };
    const now = ontoSaved(edited(draft, { report: { ...draft.report, mail } }), newest).draft.report.mail;
    expect(now).toEqual({ ...mail, to: "them@b" });
  });

  it("never gives a second AI of one provider to another", () => {
    const before = withAi("claude-code", "strong");
    const theirs = withAi("openai", "their-model");
    const mine = edited(before, { report: { ...before.report, reviewer: "stronger" } });
    expect(ontoSaved(mine, before).draft.report).toMatchObject({ review: true, reviewer: "stronger" });
    expect(ontoSaved(mine, theirs).draft.report).toMatchObject({ review: true, reviewer: "their-model" });
    const moved = edited(before, { ai: { ...before.ai, provider: "openai" } });
    expect(ontoSaved(moved, withAi("claude-code", "stronger")).draft.report).toMatchObject({ review: false, reviewer: "" });
  });
});
