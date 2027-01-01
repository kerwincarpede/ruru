import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SecurityAgentPage from "./SecurityAgentPage";
import type { Assessment, ReportItem, SecurityAgent } from "../app/api";
import { mockCommands, type CommandHandlers } from "../test/mockCommands";

const off: SecurityAgent = {
  supported: true,
  enabled: false,
  running: false,
  connected: false,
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
  instructions: "Ruru's instructions",
  defaultInstructions: "Ruru's instructions",
  normal: "Ruru's normal",
  defaultNormal: "Ruru's normal",
  assessments: 3,
  assessmentLimit: 30,
  report: {
    ownAi: false,
    aiProvider: "none",
    aiModel: "",
    aiUrl: "",
    aiKeySaved: false,
    instructions: "Ruru's report instructions",
    defaultInstructions: "Ruru's report instructions",
    gotify: true,
    homeAssistant: true,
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
    defaultReviewer: "claude-opus-5-6",
    targets: ["All cameras", "Group: Front", "front_door"],
    target: "All cameras",
    minutes: 10,
  },
  home: { url: "", tokenSaved: false, entities: [], alarm: "", cameras: [], checks: 2, checkLimit: 60 },
};
const on: SecurityAgent = { ...off, enabled: true, running: true, connected: true };
const withAi: SecurityAgent = { ...on, aiProvider: "openai", aiModel: "eyes-1", aiKeySaved: true };
const high: Assessment = { at: 1000, threat: "high", confidence: "medium", seen: "Someone forces the door.", why: "It looks like a break-in.", model: "OpenAI (eyes-1)" };

const report: ReportItem = { id: "2000-ab", title: "Gate beam", created: 2000, finished: true, threat: "high" };

async function open(agent: SecurityAgent, handlers: CommandHandlers = {}) {
  const calls = mockCommands({ security_agent: () => agent, security_past_incidents: () => [], security_reports: () => [], security_on_this_computer: () => false, ...handlers });
  const onClose = vi.fn();
  render(<SecurityAgentPage cameras={["front_door", "garage"]} onClose={onClose} />);
  await screen.findByRole("switch", { name: "Turn on the security agent" });
  await waitFor(() => expect(calls.map((call) => call.cmd)).toContain("security_past_incidents"));
  await waitFor(() => expect(calls.filter((call) => call.cmd === "security_reports")).toHaveLength(2));
  return { calls, onClose };
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (role: string, name: string) => fireEvent.click(screen.getByRole(role, { name }));
const part = (name: string) => {
  const head = screen.getByRole("button", { name });
  if (head.getAttribute("aria-expanded") === "false") fireEvent.click(head);
};

const last = <T extends { cmd: string }>(calls: T[]) => calls.filter(({ cmd }) => cmd !== "security_agent").slice(-1)[0];

describe("SecurityAgentPage", () => {
  it("starts off, with alerts on every camera", async () => {
    await open(off);
    expect(screen.getByRole("switch", { name: "Turn on the security agent" })).not.toBeChecked();
    part("What to watch");
    expect(screen.getByRole("checkbox", { name: "Alerts" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Detections" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "All cameras" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Garage" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Security agent is off");
    part("What is sent where");
    expect(screen.getByRole("region", { name: "What is sent where" })).toHaveTextContent("Nothing. No AI is chosen.");
  });

  it("asks for a saved mail password again when its server changes", async () => {
    const saved = { ...on, report: { ...on.report, email: true, mailHost: "mail.local", mailPort: 465, mailUsername: "me", mailPasswordSaved: true, mailFrom: "a@b", mailTo: "a@b" } };
    await open(saved);
    part("Alerts and reports");
    expect(screen.queryByText(/Enter the .* again/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Mail server" }), { target: { value: "other.local" } });
    expect(screen.getByLabelText("Mail password")).toHaveAttribute("placeholder", "");
    expect(screen.getByText(/Enter the password again/)).toBeInTheDocument();
  });

  it("says once why the mail server can't be used, whether testing or saving", async () => {
    const again = "Enter the mail password again.";
    const fail = () => {
      throw new Error(again);
    };
    const saved = { ...on, report: { ...on.report, email: true, mailHost: "mail.local", mailPort: 465, mailFrom: "a@b", mailTo: "a@b" } };
    await open(saved, { test_security_mail: fail, save_security_agent: fail });
    part("Alerts and reports");
    const test = screen.getByRole("button", { name: "Test the mail server" });
    fireEvent.click(test);
    expect(await screen.findByText(again)).toBeInTheDocument();
    type("Days to keep", "7");
    click("button", "Save");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    expect(screen.getAllByText(again)).toHaveLength(1);
    fireEvent.click(test);
    await waitFor(() => expect(test).toHaveTextContent(/^Test$/));
    expect(screen.getAllByText(again)).toHaveLength(1);
  });

  it("turns the agent on with the chosen cameras and severities", async () => {
    const { calls, onClose } = await open(off, { save_security_agent: () => on });
    click("switch", "Turn on the security agent");
    part("What to watch");
    click("checkbox", "Detections");
    click("checkbox", "All cameras");
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose at least one camera");
    expect(screen.getByRole("checkbox", { name: "All cameras" })).toHaveFocus();
    click("checkbox", "Front door");
    click("checkbox", "Garage");
    click("checkbox", "Garage");
    type("Link address", "http://wall.local:8790");
    type("Seconds before the trigger", "61");
    click("button", "Save");
    expect(await screen.findByText("Start from 0 to 60 seconds before the trigger.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Seconds before the trigger" })).toHaveFocus();
    type("Seconds before the trigger", "12");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls)).toEqual({
      cmd: "save_security_agent",
      payload: {
        input: {
          enabled: true,
          analysis: null,
          cameras: ["front_door"],
          alerts: true,
          detections: true,
          before: 12,
          linkAddress: "http://wall.local:8790",
          ai: { provider: "none", model: "", url: "", key: null },
          instructions: "Ruru's instructions",
          normal: "Ruru's normal",
          report: {
            ai: null,
            instructions: "Ruru's report instructions",
            gotify: true,
            homeAssistant: true,
            email: false,
            mail: { host: "", port: 465, security: "tls", username: "", password: null, from: "", to: "" },
            keepDays: 30,
            reviewer: "",
          },
          home: { url: "", token: null, entities: [], alarm: "", cameras: [] },
        },
      },
    });
  });

  it("sends Incident analysis only when it was changed here", async () => {
    const { calls, onClose } = await open(on, { save_security_agent: () => on });
    part("What to watch");
    click("switch", "Incident analysis");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls).payload).toMatchObject({ input: { analysis: false, cameras: [] } });
  });

  it("saves only what was changed here over what was changed somewhere else", async () => {
    const before = { ...on, home: { ...on.home, url: "http://ha.local:8123", tokenSaved: true, alarm: "alarm_control_panel.home" } };
    const newest: SecurityAgent = {
      ...before,
      before: 20,
      aiProvider: "openai",
      aiModel: "eyes-1",
      aiKeySaved: true,
      home: { ...before.home, cameras: ["garage"] },
      report: { ...before.report, mailHost: "mail.local", mailPort: 465 },
    };
    let now: SecurityAgent = before;
    const { calls, onClose } = await open(before, { security_agent: () => now, save_security_agent: () => newest });
    now = newest;
    type("Days to keep", "60");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls).payload).toMatchObject({
      input: {
        before: 20,
        ai: { provider: "openai", model: "eyes-1", key: null },
        home: { url: "http://ha.local:8123", token: null, alarm: "alarm_control_panel.home", cameras: ["garage"] },
        report: { keepDays: 60, mail: { host: "mail.local", port: 465, password: null } },
      },
    });
  });

  it("shows what was changed somewhere else, and keeps what was typed and tested here", async () => {
    vi.useFakeTimers();
    let now: SecurityAgent = withAi;
    mockCommands({ security_agent: () => now, security_past_incidents: () => [], security_reports: () => [], test_security_ai: () => ({ at: 1000, threat: "none", confidence: "high", seen: "A drawn house", why: "", model: "eyes-2" }) });
    render(<SecurityAgentPage cameras={["garage"]} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    type("Model", "eyes-2");
    now = { ...withAi, before: 20 };
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByLabelText("Seconds before the trigger")).toHaveValue("20");
    expect(screen.getByLabelText("Model")).toHaveValue("eyes-2");
    click("button", "Test the AI");
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(screen.getByText("The AI answered")).toBeInTheDocument();
    expect(screen.getByText("Unsaved: Looks while it happens")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("shows how the service is doing", async () => {
    await open({ ...on, connected: false, message: "The broker at ha.local:1883 did not answer." });
    expect(screen.getByRole("status")).toHaveTextContent("Security agent is connecting…");
    expect(screen.getByRole("alert")).toHaveTextContent("did not answer");
  });

  it("keeps a chosen camera Frigate no longer lists, so it can be unticked", async () => {
    await open({ ...on, running: false, cameras: ["old_gate", "turned_off"], gone: ["old_gate"], home: { ...on.home, url: "http://ha:8123", tokenSaved: true, alarm: "alarm_control_panel.home", cameras: ["old_gate"] } });
    part("What to watch");
    expect(screen.getByRole("checkbox", { name: "Old gate (not in Frigate)" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Turned off" })).toBeChecked();
    part("Home Assistant and the alarm");
    expect(screen.getByRole("checkbox", { name: "Old gate (not in Frigate)" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Security agent is not running");
  });

  it("stays open with the reason when Save fails", async () => {
    const { onClose } = await open(off, {
      save_security_agent: () => {
        throw "Save your Frigate URL before turning on the security agent.";
      },
    });
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    click("switch", "Turn on the security agent");
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Save your Frigate URL");
    expect(onClose).not.toHaveBeenCalled();
    click("button", "Cancel");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says why the settings could not be read", async () => {
    mockCommands({
      security_agent: () => {
        throw "agent.json is not valid";
      },
    });
    render(<SecurityAgentPage cameras={[]} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("agent.json is not valid");
  });

  it("saves the AI with its key and the owner's texts, and restores Ruru's", async () => {
    const { calls, onClose } = await open({ ...on, instructions: "Mine" }, { save_security_agent: () => on });
    expect(screen.getByText(/^3 of 30 assessments used in the last hour\./)).toBeInTheDocument();
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
    type("AI", "openrouter");
    expect(screen.getByRole("button", { name: "Test the AI" })).toBeDisabled();
    type("Model", "company/eyes");
    type("API key", "secret");
    expect(screen.getByRole("button", { name: "Test the AI" })).toBeEnabled();
    expect(screen.getByText(/Up to 18 pictures.*to OpenRouter and a company it picks/)).toBeInTheDocument();
    part("What the AI is told");
    click("button", "Restore default: Live assessment instructions");
    expect(screen.getByLabelText("Live assessment instructions")).toHaveValue("Ruru's instructions");
    expect(screen.getByLabelText("Live assessment instructions")).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Restore default: What is normal at home" })).not.toBeInTheDocument();
    type("What is normal at home", "The gate squeaks.");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls).payload).toMatchObject({
      input: { ai: { provider: "openrouter", model: "company/eyes", url: "", key: "secret" }, instructions: "Ruru's instructions", normal: "The gate squeaks." },
    });
  });

  it("warns when Ollama is on this computer, and not when it is elsewhere", async () => {
    await open(on, { security_on_this_computer: ({ url }) => url.includes("localhost") });
    type("AI", "ollama");
    type("Ollama URL", "http://localhost:11434");
    expect(await screen.findByRole("note")).toHaveTextContent("can make the cameras stutter");
    type("Ollama URL", "http://192.168.1.20:11434");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
  });

  it("tests the AI with the saved key and shows its answer or what went wrong", async () => {
    let fail = false;
    const { calls } = await open(withAi, {
      test_security_ai: () => {
        if (fail) throw "OpenAI refused the key.";
        return high;
      },
    });
    expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", "Saved");
    click("button", "Test the AI");
    const answer = await screen.findByRole("region", { name: "The AI answered" });
    expect(answer).toHaveTextContent("High threat");
    expect(answer).toHaveTextContent("Confidence: medium");
    expect(last(calls)).toEqual({ cmd: "test_security_ai", payload: { ai: { provider: "openai", model: "eyes-1", url: "", key: null }, reports: false } });
    fail = true;
    type("API key", "wrong");
    expect(screen.queryByRole("region", { name: "The AI answered" })).not.toBeInTheDocument();
    click("button", "Test the AI");
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI refused the key.");
    type("AI", "claude-code");
    expect(screen.getByLabelText("Model")).toHaveDisplayValue("Sonnet 5.6");
    expect(screen.getByLabelText("Claude Code token")).toHaveAttribute("placeholder", "");
    expect(screen.getByRole("button", { name: "Test the AI" })).toBeEnabled();
  });

  it("tries the texts on the page on a past incident, beside its saved answer", async () => {
    let fail = false;
    const { calls } = await open(withAi, {
      security_past_incidents: () => [
        { id: "2000-ab", started: 2000, title: "Gate beam", saved: high },
        { id: "1000-ab", started: 1000, title: "Alert at Yard", saved: null },
      ],
      try_security_incident: () => {
        if (fail) throw "The limit of 30 assessments an hour is reached.";
        return { ...high, threat: null, confidence: null, seen: "", why: "OpenAI did not answer within 60 seconds." };
      },
    });
    part("What the AI is told");
    expect(await screen.findByRole("region", { name: "Saved answer" })).toHaveTextContent("High threat");
    type("Live assessment instructions", "Look harder.");
    click("button", "Try");
    const answer = await screen.findByRole("region", { name: "New answer" });
    expect(answer).toHaveTextContent("Not assessed");
    expect(answer).toHaveTextContent("did not answer within 60 seconds");
    expect(last(calls)).toEqual({
      cmd: "try_security_incident",
      payload: { id: "2000-ab", ai: { provider: "openai", model: "eyes-1", url: "", key: null }, instructions: "Look harder.", normal: "Ruru's normal" },
    });
    type("What is normal at home", "A cat.");
    expect(screen.queryByRole("region", { name: "New answer" })).not.toBeInTheDocument();
    click("button", "Try");
    await screen.findByRole("region", { name: "New answer" });
    type("Incident", "1000-ab");
    expect(screen.queryByRole("region", { name: "New answer" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Saved answer" })).toHaveTextContent("Not assessed");
    fail = true;
    click("button", "Try");
    expect(await screen.findByRole("alert")).toHaveTextContent("The limit of 30");
  });

  it("drops an answer that arrives after the texts were edited", async () => {
    const answers: ((answer: Assessment) => void)[] = [];
    await open(withAi, {
      security_past_incidents: () => [{ id: "2000-ab", started: 2000, title: "Gate beam", saved: null }],
      try_security_incident: () => new Promise((resolve) => answers.push(resolve)),
    });
    part("What the AI is told");
    await screen.findByRole("region", { name: "Saved answer" });
    click("button", "Try");
    await waitFor(() => expect(answers).toHaveLength(1));
    type("Live assessment instructions", "Look harder.");
    click("button", "Try");
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[1]({ ...high, seen: "For the new text." });
    expect(await screen.findByRole("region", { name: "New answer" })).toHaveTextContent("For the new text.");
    await act(async () => answers[0]({ ...high, seen: "For the old text." }));
    expect(screen.getByRole("region", { name: "New answer" })).toHaveTextContent("For the new text.");
  });

  it("keeps a pending report action from running twice", async () => {
    let finish = () => {};
    const pending = () => new Promise<null>((resolve) => (finish = () => resolve(null)));
    const { calls } = await open(on, {
      security_reports: () => [report],
      analyse_recent_events: pending,
      delete_security_report: pending,
    });
    part("Saved reports");
    const analyse = screen.getByRole("button", { name: "Analyse recent events" });
    fireEvent.click(analyse);
    expect(analyse).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText("Last minutes"), { key: "Enter" });
    await act(async () => finish());
    expect(calls.filter(({ cmd }) => cmd === "analyse_recent_events")).toHaveLength(1);
    expect(analyse).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /^Delete:/ }));
    const remove = screen.getByRole("button", { name: /^Delete now/ });
    fireEvent.click(remove);
    expect(remove).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Keep:/ })).toBeDisabled();
    fireEvent.click(remove);
    await act(async () => finish());
    expect(calls.filter(({ cmd }) => cmd === "delete_security_report")).toHaveLength(1);
  });

  it("recovers the saved reports after the list fails to load", async () => {
    let offline = true;
    await open(on, {
      security_reports: () => {
        if (offline) throw new Error("Could not read the reports.");
        return [report];
      },
    });
    part("Saved reports");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the reports.");
    offline = false;
    click("button", "Try again");
    expect(await screen.findByRole("list", { name: "Reports" })).toHaveTextContent("Gate beam");
    expect(screen.queryByText("Could not read the reports.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("lists the reports, and opens, exports and deletes one", async () => {
    let listed = [report, { ...report, id: "1000-ab", title: "Alert at Yard", threat: null }];
    const { calls } = await open(on, {
      security_reports: () => listed,
      security_report: () => "<h1>Gate beam</h1>",
      export_security_report: () => "/home/me/Downloads/ruru-report.html",
      delete_security_report: ({ id }) => {
        listed = listed.filter((one) => one.id !== id);
        return null;
      },
    });
    part("Saved reports");
    const items = within(await screen.findByRole("list", { name: "Reports" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("High threat");
    expect(items[1]).toHaveTextContent("Not assessed");
    fireEvent.click(within(items[0]).getByRole("button", { name: /^Open/ }));
    const frame = await screen.findByTitle("Gate beam");
    expect(frame).toHaveAttribute("srcdoc", "<h1>Gate beam</h1>");
    expect(frame).toHaveAttribute("sandbox", "");
    fireEvent.click(screen.getByRole("button", { name: /^Export as HTML/ }));
    expect(await screen.findByText("Saved as /home/me/Downloads/ruru-report.html")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Delete:/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Keep/ }));
    expect(calls.map((call) => call.cmd)).not.toContain("delete_security_report");
    fireEvent.click(screen.getByRole("button", { name: /^Delete:/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete now/ }));
    expect(await screen.findByText("Deleted.")).toBeInTheDocument();
    expect(calls.find((call) => call.cmd === "delete_security_report")?.payload).toEqual({ id: "2000-ab" });
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Reports" })).getAllByRole("listitem")).toHaveLength(1));
  });

  it("goes back to the list, and says why a report could not be opened", async () => {
    let fail = false;
    await open(on, {
      security_reports: () => [report],
      security_report: () => {
        if (fail) throw "Could not read that report.";
        return "<p>Report</p>";
      },
    });
    part("Saved reports");
    fireEvent.click(await screen.findByRole("button", { name: /^Open/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to reports" }));
    expect(screen.queryByTitle("Gate beam")).not.toBeInTheDocument();
    fail = true;
    fireEvent.click(screen.getByRole("button", { name: /^Open/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read that report.");
  });

  it("asks the service for a report on recent events and shows it once it is done", async () => {
    let listed: ReportItem[] = [];
    const { calls } = await open(on, {
      security_reports: () => listed,
      analyse_recent_events: () => {
        listed = [{ ...report, title: "Last 5 minutes at Front", finished: false, threat: null }];
        return null;
      },
    });
    part("Saved reports");
    expect(screen.getByText(/^No reports yet/)).toBeInTheDocument();
    type("Last minutes", "61");
    click("button", "Analyse recent events");
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose from 1 to 60 minutes.");
    vi.useFakeTimers();
    try {
      type("Last minutes", "5");
      type("Cameras to analyse", "Group: Front");
      click("button", "Analyse recent events");
      await act(() => vi.advanceTimersByTimeAsync(0));
      await act(() => vi.advanceTimersByTimeAsync(3100));
      expect(calls.find((call) => call.cmd === "analyse_recent_events")?.payload).toEqual({ target: "Group: Front", minutes: 5 });
      expect(screen.getByRole("listitem")).toHaveTextContent("Writing…");
      expect(screen.getByRole("button", { name: /^Open/ })).toBeDisabled();
      listed = [{ ...listed[0], finished: true, threat: "low" }];
      await act(() => vi.advanceTimersByTimeAsync(3100));
      expect(screen.getByRole("listitem")).toHaveTextContent("Low threat");
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      const asked = calls.filter((call) => call.cmd === "security_reports").length;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(calls.filter((call) => call.cmd === "security_reports")).toHaveLength(asked);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers recent events only while the agent runs", async () => {
    await open(off);
    part("Saved reports");
    expect(screen.getByRole("button", { name: "Analyse recent events" })).toBeDisabled();
  });

  it("ignores a late connection result after editing the mail recipient", async () => {
    let finish = () => {};
    await open(on, { test_security_mail: () => new Promise((resolve) => (finish = () => resolve(null))) });
    part("Alerts and reports");
    click("switch", "Email");
    fireEvent.change(screen.getByRole("textbox", { name: "Mail server" }), { target: { value: "smtp.home.local" } });
    type("From", "ruru@home.local");
    type("To", "first@home.local");
    click("button", "Test the mail server");
    type("To", "second@home.local");
    await act(async () => finish());
    expect(screen.queryByText("Sent. Check your inbox.")).not.toBeInTheDocument();
  });

  it("saves where reports go, the mail server, their own AI and the days to keep", async () => {
    const { calls, onClose } = await open(on, { save_security_agent: () => on, test_security_mail: () => null });
    part("Alerts and reports");
    const sendTo = within(screen.getByRole("group", { name: "Send reports to" }));
    fireEvent.click(sendTo.getByRole("switch", { name: "Home Assistant" }));
    expect(screen.queryByLabelText("Mail server")).not.toBeInTheDocument();
    fireEvent.click(sendTo.getByRole("switch", { name: "Email" }));
    expect(screen.getByRole("button", { name: "Test the mail server" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Mail server" }), { target: { value: "smtp.home.local" } });
    type("Encryption", "starttls");
    expect(screen.getByLabelText("Port")).toHaveValue("587");
    type("Mail username", "me");
    type("Mail password", "secret");
    type("From", "ruru@home.local");
    type("To", "me@home.local");
    click("button", "Test the mail server");
    expect(await screen.findByText("Sent. Check your inbox.")).toBeInTheDocument();
    const mail = { host: "smtp.home.local", port: 587, security: "starttls", username: "me", password: "secret", from: "ruru@home.local", to: "me@home.local" };
    expect(last(calls)).toEqual({ cmd: "test_security_mail", payload: { mail } });
    type("AI for reports", "claude-code");
    type("Report model", "claude-haiku-5-5");
    type("Report instructions", "Be brief.");
    type("Days to keep", "7");
    expect(screen.getByText(/Up to 28 pictures a report.*to Anthropic/)).toBeInTheDocument();
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls).payload).toMatchObject({
      input: {
        report: {
          ai: { provider: "claude-code", model: "claude-haiku-5-5", url: "", key: null },
          instructions: "Be brief.",
          gotify: true,
          homeAssistant: false,
          email: true,
          mail,
          keepDays: 7,
        },
      },
    });
  });

  it("keeps the mail password for its own server only, and says why a test failed", async () => {
    const mailed = { ...on.report, email: true, mailHost: "smtp.home.local", mailPort: 465, mailUsername: "me", mailPasswordSaved: true, mailFrom: "a@b.c", mailTo: "a@b.c" };
    await open(
      { ...on, report: mailed },
      {
        test_security_mail: () => {
          throw "The mail server refused the message.";
        },
      },
    );
    part("Alerts and reports");
    expect(screen.getByLabelText("Mail password")).toHaveAttribute("placeholder", "Saved");
    click("button", "Test the mail server");
    expect(await screen.findByRole("alert")).toHaveTextContent("refused the message");
    type("Mail username", "you");
    expect(screen.getByLabelText("Mail password")).toHaveAttribute("placeholder", "");
  });

  it("tests the report AI with its own saved key, and an edit clears the answer", async () => {
    const own = { ...on.report, ownAi: true, aiProvider: "openai" as const, aiModel: "eyes-2", aiKeySaved: true };
    const { calls } = await open({ ...on, report: own }, { test_security_ai: () => high });
    click("button", "Test the report AI");
    expect(await screen.findByRole("region", { name: "The report AI answered" })).toHaveTextContent("High threat");
    expect(last(calls)).toEqual({ cmd: "test_security_ai", payload: { ai: { provider: "openai", model: "eyes-2", url: "", key: null }, reports: true } });
    type("Report instructions", "Be brief.");
    expect(screen.queryByRole("region", { name: "The report AI answered" })).not.toBeInTheDocument();
  });

  it("writes a past report again with what is on the page, beside the saved one", async () => {
    let fail = false;
    const { calls } = await open({ ...withAi, report: { ...withAi.report, reviewer: "eyes-9" } }, {
      security_reports: () => [{ ...report, id: "3000-ab", finished: false }, report],
      security_report: () => "<p>Old words</p>",
      try_security_report: () => {
        if (fail) throw "OpenAI refused the key.";
        return "<p>New words</p>";
      },
    });
    part("What the AI is told");
    expect(await screen.findByLabelText("Saved report")).toHaveValue("2000-ab");
    type("Report instructions", "Be brief.");
    click("button", "Try the report");
    expect(await screen.findByTitle("New report")).toHaveAttribute("srcdoc", "<p>New words</p>");
    expect(screen.getByTitle("Report before")).toHaveAttribute("srcdoc", "<p>Old words</p>");
    expect(calls.find((call) => call.cmd === "try_security_report")?.payload).toEqual({
      id: "2000-ab",
      ai: { provider: "openai", model: "eyes-1", url: "", key: null },
      reportAi: null,
      reviewer: "eyes-9",
      instructions: "Be brief.",
      normal: "Ruru's normal",
    });
    for (const [label, text] of [
      ["What is normal at home", "A cat."],
      ["Report instructions", "Be thorough."],
    ]) {
      type(label, text);
      expect(screen.queryByTitle("New report")).not.toBeInTheDocument();
      click("button", "Try the report");
      await screen.findByTitle("New report");
    }
    fail = true;
    click("button", "Try the report");
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI refused the key.");
    type("AI for reports", "none");
    expect(screen.getByRole("button", { name: "Try the report" })).toBeDisabled();
  });

  it("says when there is no past incident to try, or why they could not be read", async () => {
    await open(on);
    part("What the AI is told");
    expect(await screen.findByText("No ended incidents with pictures yet.")).toBeInTheDocument();
    cleanup();
    await open(on, {
      security_past_incidents: () => {
        throw "Could not read the saved incidents.";
      },
    });
    part("What the AI is told");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the saved incidents.");
  });

  it("says in one line what each part is set to, and opens one at a time", async () => {
    await open({ ...withAi, normal: "The gate squeaks.", report: { ...on.report, reviewer: "eyes-9" } });
    const head = (name: string) => screen.getByRole("button", { name });
    expect(head("What to watch")).toHaveAccessibleDescription("Alerts on every camera");
    expect(head("What the AI is told")).toHaveAccessibleDescription("Ruru’s own instructions");
    expect(head("Alerts and reports")).toHaveAccessibleDescription("Reports go to Gotify and Home Assistant. No pictures in Gotify");
    expect(head("Saved reports")).toHaveAccessibleDescription("None yet");
    expect(head("What is sent where")).toHaveAccessibleDescription("Pictures and details go to OpenAI, Home Assistant and Gotify");
    part("Saved reports");
    part("What to watch");
    expect(head("Saved reports")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("Last minutes")).not.toBeVisible();
    click("checkbox", "Detections");
    expect(head("What to watch")).toHaveAccessibleDescription("Unsaved. Alerts and detections on every camera");
    fireEvent.click(head("What to watch"));
    expect(head("What to watch")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "What to watch" })).not.toBeInTheDocument();
    expect(screen.getByText("Unsaved: What to watch")).toBeInTheDocument();
  });

  it("has a second AI check each report, by a model of the same provider", async () => {
    const own = { ...on.report, ownAi: true, aiProvider: "openai" as const, aiModel: "eyes-2", aiKeySaved: true };
    const { calls, onClose } = await open({ ...on, report: own }, { test_security_ai: () => high, save_security_agent: () => on });
    const reviewer = () => screen.getByRole("switch", { name: "Have a second AI check each report" });
    expect(reviewer()).not.toBeChecked();
    expect(reviewer()).toHaveAccessibleDescription(/One more question for each report, sent to the same AI provider. If it fails, the first report is kept/);
    expect(screen.queryByLabelText("Reviewer model")).not.toBeInTheDocument();
    fireEvent.click(reviewer());
    expect(screen.getByLabelText("Reviewer model")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Test the second AI" })).toBeDisabled();
    part("What to watch");
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the reviewer model");
    expect(screen.getByLabelText("Reviewer model")).toHaveFocus();
    expect(screen.getByLabelText("Reviewer model")).toBeInvalid();
    expect(calls.map((call) => call.cmd)).not.toContain("save_security_agent");
    type("Reviewer model", " eyes-9 ");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    click("button", "Test the second AI");
    expect(await screen.findByRole("region", { name: "The second AI answered" })).toHaveTextContent("High threat");
    expect(last(calls)).toEqual({ cmd: "test_security_ai", payload: { ai: { provider: "openai", model: " eyes-9 ", url: "", key: null }, reports: true } });
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls).payload).toMatchObject({ input: { report: { reviewer: "eyes-9" } } });
  });

  it("offers Claude Code's models by name, and any other by typing it", async () => {
    const { calls } = await open({ ...on, aiProvider: "claude-code", aiModel: "sonnet", report: { ...on.report, reviewer: "claude-opus-5-6" } }, { save_security_agent: () => on });
    expect(screen.getByLabelText("Model")).toHaveDisplayValue("Other…");
    expect(screen.getByLabelText("Model name")).toHaveValue("sonnet");
    expect(screen.getByLabelText("Reviewer model")).toHaveDisplayValue("Opus 5.6 (Ruru’s choice)");
    type("Model", "claude-haiku-5-5");
    expect(screen.queryByLabelText("Model name")).not.toBeInTheDocument();
    type("Reviewer model", "other");
    const name = screen.getByLabelText("Reviewer model name");
    expect(name).toHaveFocus();
    expect(name).toBeValid();
    fireEvent.blur(name);
    expect(name).toBeInvalid();
    expect(screen.getByText("Enter the model’s name, such as claude-opus-5-6.")).toBeInTheDocument();
    type("Reviewer model name", "my model");
    expect(screen.getByText("A model’s name has no spaces.")).toBeInTheDocument();
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("A model’s name has no spaces.");
    expect(name).toHaveFocus();
    expect(calls.map((call) => call.cmd)).not.toContain("save_security_agent");
    type("Reviewer model name", " claude-opus-5-6 ");
    fireEvent.blur(name);
    expect(name).toHaveValue("claude-opus-5-6");
    expect(name).toBeValid();
  });

  it("resets the reviewer when the provider for reports changes", async () => {
    await open({ ...withAi, report: { ...on.report, reviewer: "eyes-9" } });
    const reviewer = () => screen.getByRole("switch", { name: "Have a second AI check each report" });
    expect(screen.getByLabelText("Reviewer model")).toHaveValue("eyes-9");
    type("AI", "claude-code");
    expect(screen.getByLabelText("Reviewer model")).toHaveValue("claude-opus-5-6");
    type("AI for reports", "ollama");
    expect(reviewer()).not.toBeChecked();
    type("AI", "openrouter");
    expect(reviewer()).not.toBeChecked();
    type("AI for reports", "none");
    expect(reviewer()).toBeDisabled();
    expect(reviewer()).toHaveAccessibleDescription("Choose an AI for reports first.");
    type("AI for reports", "claude-code");
    expect(reviewer()).toBeChecked();
    fireEvent.click(reviewer());
    fireEvent.click(reviewer());
    expect(screen.getByLabelText("Reviewer model")).toHaveValue("claude-opus-5-6");
  });

  it("opens the part a refused save is about", async () => {
    await open(on, {
      save_security_agent: () => {
        throw "Enter a link address with this computer’s name and a port from 1024, such as http://192.168.1.10:8790.";
      },
    });
    part("Alerts and reports");
    type("Link address", "nowhere");
    part("What to watch");
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a link address");
    expect(screen.getByRole("region", { name: "Alerts and reports" })).toBeInTheDocument();
  });

  it("shows the newest reports first and the rest when asked", async () => {
    await open(on, { security_reports: () => Array.from({ length: 7 }, (_, index) => ({ ...report, id: `${index}`, title: `Report ${index}` })) });
    part("Saved reports");
    expect(await screen.findAllByRole("listitem")).toHaveLength(5);
    click("button", "Show all 7");
    expect(screen.getAllByRole("listitem")).toHaveLength(7);
    click("button", "Show fewer");
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
  });

  const ha = { url: "http://ha:8123", tokenSaved: true, entities: ["binary_sensor.gate"], alarm: "alarm_control_panel.home", cameras: ["garage"], checks: 2, checkLimit: 60 };
  const entities = [
    { id: "alarm_control_panel.home", name: "House alarm" },
    { id: "binary_sensor.gate", name: "Side gate" },
    { id: "lock.shed", name: "Shed lock" },
  ];

  it("ignores a late connection result from a different Home Assistant", async () => {
    let finish = () => {};
    await open(withAi, { test_security_home: () => new Promise((resolve) => (finish = () => resolve(entities))) });
    part("Home Assistant and the alarm");
    type("Home Assistant address", "http://old:8123");
    type("Home Assistant token", "secret");
    click("button", "Test Home Assistant");
    type("Home Assistant address", "http://new:8123");
    await act(async () => finish());
    expect(screen.queryByRole("checkbox", { name: "Side gate" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Connected. Found/)).not.toBeInTheDocument();
  });

  it("connects to Home Assistant and picks the sensors, the alarm and its cameras", async () => {
    const { calls, onClose } = await open(withAi, { test_security_home: () => entities, save_security_agent: () => withAi });
    part("Home Assistant and the alarm");
    const test = screen.getByRole("button", { name: "Test Home Assistant" });
    expect(test).toBeDisabled();
    expect(screen.queryByLabelText("Alarm")).not.toBeInTheDocument();
    type("Home Assistant address", " http://ha:8123 ");
    type("Home Assistant token", "secret");
    expect(screen.getByText("Choose Test to list your entities.")).toBeInTheDocument();
    fireEvent.click(test);
    expect(await screen.findByText("Connected. Found 3 entities.")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Sensors" })).getByText(/Choose the sensors that can set off your alarm/)).toBeInTheDocument();
    type("Find an entity", "nothing");
    expect(screen.getByText("Nothing found.")).toBeInTheDocument();
    type("Find an entity", "shed");
    expect(screen.queryByRole("checkbox", { name: "Side gate" })).not.toBeInTheDocument();
    click("checkbox", "Shed lock");
    type("Alarm", "alarm_control_panel.home");
    expect(screen.getByText("2 of 60 alarm checks used in the last hour.")).toBeInTheDocument();
    fireEvent.click(document.querySelector("#home-every-camera")!);
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose at least one alarm camera");
    const alarmCameras = within(screen.getByRole("group", { name: "Alarm cameras" }));
    fireEvent.click(alarmCameras.getByRole("checkbox", { name: "Garage" }));
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(last(calls).payload).toMatchObject({
      input: { home: { url: "http://ha:8123", token: "secret", entities: ["lock.shed"], alarm: "alarm_control_panel.home", cameras: ["garage"] } },
    });
  });

  it("says when a token is refused and keeps a saved one only for its own address", async () => {
    const refused = "This Home Assistant token can control entities, so Ruru does not use it.";
    const { calls } = await open(
      { ...withAi, home: ha },
      {
        test_security_home: () => {
          throw new Error(refused);
        },
      },
    );
    part("Home Assistant and the alarm");
    expect(screen.getByLabelText("Home Assistant token")).toHaveAttribute("placeholder", "Saved");
    expect(screen.getByRole("checkbox", { name: "binary_sensor.gate" })).toBeChecked();
    expect(screen.getByLabelText("Alarm")).toHaveValue("alarm_control_panel.home");
    click("button", "Test Home Assistant");
    expect(await screen.findByText(refused)).toBeInTheDocument();
    expect(last(calls).payload).toMatchObject({ home: { token: null } });
    type("Home Assistant address", "http://other:8123");
    expect(screen.queryByText(refused)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Home Assistant token")).toHaveAttribute("placeholder", "");
    expect(screen.getByRole("button", { name: "Test Home Assistant" })).toBeDisabled();
  });

  it("says after a test that the chosen alarm is gone", async () => {
    const renamed = [{ id: "alarm_control_panel.new", name: "House alarm" }, ...entities.slice(1)];
    await open({ ...withAi, home: ha }, { test_security_home: () => renamed });
    part("Home Assistant and the alarm");
    expect(screen.queryByText(/does not have this alarm/)).not.toBeInTheDocument();
    click("button", "Test Home Assistant");
    expect(await screen.findByText("Connected. Found 3 entities, but not your alarm.")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Home Assistant does not have this alarm");
    type("Alarm", "alarm_control_panel.new");
    expect(screen.getByText("Connected. Found 3 entities.")).toBeInTheDocument();
    expect(screen.queryByText(/does not have this alarm/)).not.toBeInTheDocument();
  });

  it("warns that nothing is checked for the alarm without an AI", async () => {
    await open({ ...on, home: ha });
    part("Home Assistant and the alarm");
    expect(screen.getByRole("note")).toHaveTextContent("Threat detected is unavailable");
  });

  it("polls on its interval even when the parent passes a new status callback each render", async () => {
    vi.useFakeTimers();
    try {
      const calls = mockCommands({
        security_agent: () => off,
        security_past_incidents: () => [],
        security_reports: () => [],
        security_on_this_computer: () => false,
      });
      function Wrapper() {
        const [, setSeen] = useState<SecurityAgent | null>(null);
        return <SecurityAgentPage cameras={["front_door"]} onStatus={(next) => setSeen({ ...next })} />;
      }
      render(<Wrapper />);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(calls.filter((call) => call.cmd === "security_agent")).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(calls.filter((call) => call.cmd === "security_agent")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not submit the settings form when pressing Enter in Find an entity or Last minutes", async () => {
    const { calls } = await open(on, {
      test_security_home: () => [{ id: "binary_sensor.gate", name: "Gate", domain: "binary_sensor" }],
      analyse_recent_events: () => null,
      save_security_agent: () => on,
    });
    part("Home Assistant and the alarm");
    type("Home Assistant address", "http://ha:8123");
    type("Home Assistant token", "secret");
    click("button", "Test Home Assistant");
    const find = await screen.findByLabelText("Find an entity");
    expect(fireEvent.keyDown(find, { key: "Enter" })).toBe(false);
    expect(calls.some((call) => call.cmd === "save_security_agent")).toBe(false);

    part("Saved reports");
    const minutes = screen.getByLabelText("Last minutes");
    expect(fireEvent.keyDown(minutes, { key: "Enter" })).toBe(false);
    await waitFor(() => expect(calls.some((call) => call.cmd === "analyse_recent_events")).toBe(true));
    expect(calls.some((call) => call.cmd === "save_security_agent")).toBe(false);
  });

  it("clears Home Assistant entities when the address changes and resets transient test errors on Discard", async () => {
    let fail = false;
    mockCommands({
      security_agent: () => on,
      security_past_incidents: () => [],
      security_reports: () => [],
      security_on_this_computer: () => false,
      test_security_home: () => {
        if (fail) throw new Error("Home Assistant refused the token.");
        return [{ id: "binary_sensor.gate", name: "Gate", domain: "binary_sensor" }];
      },
    });
    render(<SecurityAgentPage cameras={["front_door"]} remote />);
    await screen.findByRole("switch", { name: "Turn on the security agent" });
    part("Home Assistant and the alarm");
    type("Home Assistant address", "http://ha-1:8123");
    type("Home Assistant token", "secret");
    click("button", "Test Home Assistant");
    expect(await screen.findByRole("checkbox", { name: "Gate" })).toBeInTheDocument();
    type("Home Assistant address", "http://ha-2:8123");
    expect(screen.queryByRole("checkbox", { name: "Gate" })).not.toBeInTheDocument();

    fail = true;
    click("button", "Test Home Assistant");
    expect(await screen.findByText("Home Assistant refused the token.")).toBeInTheDocument();
    click("button", "Discard");
    expect(screen.queryByText("Home Assistant refused the token.")).not.toBeInTheDocument();
  });

  it("keeps the Home Assistant entity picker visible while re-testing", async () => {
    let finish: (value: { id: string; name: string; domain: string }[]) => void = () => {};
    let attempt = 0;
    await open(on, {
      test_security_home: () => {
        attempt += 1;
        if (attempt === 1) return [{ id: "binary_sensor.gate", name: "Gate", domain: "binary_sensor" }];
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    });
    part("Home Assistant and the alarm");
    type("Home Assistant address", "http://ha:8123");
    type("Home Assistant token", "secret");
    click("button", "Test Home Assistant");
    expect(await screen.findByRole("checkbox", { name: "Gate" })).toBeInTheDocument();
    click("button", "Test Home Assistant");
    expect(screen.getByRole("checkbox", { name: "Gate" })).toBeInTheDocument();
    expect(screen.queryByText("Choose Test to list your entities.")).not.toBeInTheDocument();
    await act(async () => finish([{ id: "binary_sensor.gate", name: "Gate", domain: "binary_sensor" }]));
    expect(await screen.findByText("Connected. Found 1 entity.")).toBeInTheDocument();
  });
});
