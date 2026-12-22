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
  alerts: true,
  detections: false,
  gotifyUrl: "",
  gotifyTokenSaved: false,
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
    targets: ["All cameras", "Group: Front", "front_door"],
    target: "All cameras",
    minutes: 10,
  },
};
const on: SecurityAgent = { ...off, enabled: true, running: true, connected: true, gotifyUrl: "https://gotify.local", gotifyTokenSaved: true };
const withAi: SecurityAgent = { ...on, aiProvider: "openai", aiModel: "eyes-1", aiKeySaved: true };
const high: Assessment = { at: 1000, threat: "high", confidence: "medium", seen: "Someone forces the door.", why: "It looks like a break-in.", model: "OpenAI (eyes-1)" };

const report: ReportItem = { id: "2000-ab", title: "Gate beam", created: 2000, finished: true, threat: "high" };

async function open(agent: SecurityAgent, handlers: CommandHandlers = {}) {
  const calls = mockCommands({ security_agent: () => agent, security_past_incidents: () => [], security_reports: () => [], security_on_this_computer: () => false, ...handlers });
  const onClose = vi.fn();
  render(<SecurityAgentPage cameras={["front_door", "garage"]} onClose={onClose} />);
  await screen.findByRole("checkbox", { name: "Turn on the security agent" });
  // Asked for once the page is up, so it does not land among a test's own calls.
  await waitFor(() => expect(calls.map((call) => call.cmd)).toContain("security_past_incidents"));
  await waitFor(() => expect(calls.filter((call) => call.cmd === "security_reports")).toHaveLength(2));
  return { calls, onClose };
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (role: string, name: string) => fireEvent.click(screen.getByRole(role, { name }));

describe("SecurityAgentPage", () => {
  it("starts off, with alerts on every camera", async () => {
    await open(off);
    expect(screen.getByRole("checkbox", { name: "Turn on the security agent" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Alerts" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Detections" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "All cameras" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Garage" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Security agent is off");
    expect(screen.getByRole("button", { name: "Test" })).toBeDisabled();
    expect(screen.getByRole("heading", { name: "What is sent where" })).toBeInTheDocument();
  });

  it("asks for a saved token and mail password again when their server changes", async () => {
    const saved = { ...on, report: { ...on.report, email: true, mailHost: "mail.local", mailPort: 465, mailUsername: "me", mailPasswordSaved: true, mailFrom: "a@b", mailTo: "a@b" } };
    await open(saved);
    expect(screen.getByLabelText("Application token")).toHaveAttribute("placeholder", "Saved");
    expect(screen.queryByText(/Enter the .* again/)).not.toBeInTheDocument();
    type("Gotify URL", "https://other.local");
    expect(screen.getByLabelText("Application token")).toHaveAttribute("placeholder", "");
    expect(screen.getByText(/Enter the token again/)).toBeInTheDocument();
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
    const test = screen.getByRole("button", { name: "Test the mail server" });
    fireEvent.click(test);
    expect(await screen.findByText(again)).toBeInTheDocument();
    click("button", "Save");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    expect(screen.getAllByText(again)).toHaveLength(1);
    fireEvent.click(test);
    await waitFor(() => expect(test).toHaveTextContent(/^Test$/));
    expect(screen.getAllByText(again)).toHaveLength(1);
  });

  it("turns the agent on with the chosen cameras, severities and Gotify", async () => {
    const { calls, onClose } = await open(off, { save_security_agent: () => on });
    click("checkbox", "Turn on the security agent");
    click("checkbox", "Detections");
    click("checkbox", "All cameras");
    click("button", "Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose at least one camera");
    click("checkbox", "Front door");
    click("checkbox", "Garage");
    click("checkbox", "Garage");
    type("Gotify URL", "https://gotify.local");
    type("Application token", "secret");
    type("Link address", "http://wall.local:8790");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls[calls.length - 1]).toEqual({
      cmd: "save_security_agent",
      payload: {
        input: {
          enabled: true,
          analysis: null,
          cameras: ["front_door"],
          alerts: true,
          detections: true,
          gotifyUrl: "https://gotify.local",
          gotifyToken: "secret",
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
          },
        },
      },
    });
  });

  it("sends Incident analysis only when it was changed here, and keeps the saved token", async () => {
    const { calls, onClose } = await open(on, { save_security_agent: () => on });
    expect(screen.getByLabelText("Application token")).toHaveAttribute("placeholder", "Saved");
    click("checkbox", "Incident analysis");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls[calls.length - 1].payload).toMatchObject({ input: { analysis: false, gotifyToken: null, cameras: [] } });
  });

  it("tests Gotify with what was typed or the saved token, and says how it went", async () => {
    let fail = false;
    const { calls } = await open(on, {
      test_security_gotify: () => {
        if (fail) throw "Gotify refused the application token.";
        return null;
      },
    });
    click("button", "Test");
    expect(await screen.findByText("Sent. Check your phone.")).toBeInTheDocument();
    expect(calls[calls.length - 1]).toEqual({ cmd: "test_security_gotify", payload: { url: "https://gotify.local", token: null } });
    fail = true;
    type("Application token", "wrong");
    expect(screen.queryByText("Sent. Check your phone.")).not.toBeInTheDocument();
    click("button", "Test");
    expect(await screen.findByRole("alert")).toHaveTextContent("Gotify refused the application token.");
    type("Application token", "");
    type("Gotify URL", "https://other.local");
    expect(screen.getByRole("button", { name: "Test" })).toBeDisabled();
  });

  it("shows how the service is doing", async () => {
    await open({ ...on, connected: false, message: "The broker at ha.local:1883 did not answer." });
    expect(screen.getByRole("status")).toHaveTextContent("Security agent is connecting…");
    expect(screen.getByRole("alert")).toHaveTextContent("did not answer");
  });

  it("keeps a chosen camera Frigate no longer lists, so it can be unticked", async () => {
    await open({ ...on, running: false, cameras: ["old_gate"] });
    expect(screen.getByRole("checkbox", { name: "Old gate" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Security agent is not running");
  });

  it("stays open with the reason when Save fails", async () => {
    const { onClose } = await open(off, {
      save_security_agent: () => {
        throw "Save your Frigate URL before turning on the security agent.";
      },
    });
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
    expect(screen.getByText("3 of 30 assessments used in the last hour.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
    type("AI", "openrouter");
    expect(screen.getByRole("button", { name: "Test the AI" })).toBeDisabled();
    type("Model", "company/eyes");
    type("API key", "secret");
    expect(screen.getByRole("button", { name: "Test the AI" })).toBeEnabled();
    expect(screen.getByText(/Up to 6 pictures.*to OpenRouter and a company it picks/)).toBeInTheDocument();
    click("button", "Restore default: Live assessment instructions");
    expect(screen.getByLabelText("Live assessment instructions")).toHaveValue("Ruru's instructions");
    expect(screen.getByRole("button", { name: "Restore default: What is normal at home" })).toBeDisabled();
    type("What is normal at home", "The gate squeaks.");
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls[calls.length - 1].payload).toMatchObject({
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
    expect(calls[calls.length - 1]).toEqual({ cmd: "test_security_ai", payload: { ai: { provider: "openai", model: "eyes-1", url: "", key: null }, reports: false } });
    fail = true;
    type("API key", "wrong");
    expect(screen.queryByRole("region", { name: "The AI answered" })).not.toBeInTheDocument();
    click("button", "Test the AI");
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI refused the key.");
    // Another AI does not get this one's key.
    type("AI", "claude-code");
    type("Model", "sonnet");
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
    expect(await screen.findByRole("region", { name: "Saved answer" })).toHaveTextContent("High threat");
    type("Live assessment instructions", "Look harder.");
    click("button", "Try");
    const answer = await screen.findByRole("region", { name: "New answer" });
    expect(answer).toHaveTextContent("Not assessed");
    expect(answer).toHaveTextContent("did not answer within 60 seconds");
    expect(calls[calls.length - 1]).toEqual({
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
    expect(screen.getByText("No reports yet.")).toBeInTheDocument();
    type("Minutes", "61");
    click("button", "Analyse recent events");
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose from 1 to 60 minutes.");
    vi.useFakeTimers();
    try {
      type("Minutes", "5");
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
      // Nothing is on its way, so the list is left alone.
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
    expect(screen.getByRole("button", { name: "Analyse recent events" })).toBeDisabled();
  });

  it("saves where reports go, the mail server, their own AI and the days to keep", async () => {
    const { calls, onClose } = await open(on, { save_security_agent: () => on, test_security_mail: () => null });
    const sendTo = within(screen.getByRole("group", { name: "Send reports to" }));
    fireEvent.click(sendTo.getByRole("checkbox", { name: "Home Assistant" }));
    expect(screen.queryByLabelText("Mail server")).not.toBeInTheDocument();
    fireEvent.click(sendTo.getByRole("checkbox", { name: "Email" }));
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
    expect(calls[calls.length - 1]).toEqual({ cmd: "test_security_mail", payload: { mail } });
    type("AI for reports", "claude-code");
    type("Report Model", "opus");
    type("Report instructions", "Be brief.");
    type("Days to keep", "7");
    expect(screen.getByText(/Up to 10 pictures a report.*to Anthropic/)).toBeInTheDocument();
    click("button", "Save");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(calls[calls.length - 1].payload).toMatchObject({
      input: {
        report: {
          ai: { provider: "claude-code", model: "opus", url: "", key: null },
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
    expect(calls[calls.length - 1]).toEqual({ cmd: "test_security_ai", payload: { ai: { provider: "openai", model: "eyes-2", url: "", key: null }, reports: true } });
    type("Report instructions", "Be brief.");
    expect(screen.queryByRole("region", { name: "The report AI answered" })).not.toBeInTheDocument();
  });

  it("writes a past report again with what is on the page, beside the saved one", async () => {
    let fail = false;
    const { calls } = await open(withAi, {
      security_reports: () => [{ ...report, id: "3000-ab", finished: false }, report],
      security_report: () => "<p>Old words</p>",
      try_security_report: () => {
        if (fail) throw "OpenAI refused the key.";
        return "<p>New words</p>";
      },
    });
    expect(await screen.findByLabelText("Past incident")).toHaveValue("2000-ab");
    type("Report instructions", "Be brief.");
    click("button", "Try the report");
    expect(await screen.findByTitle("New report")).toHaveAttribute("srcdoc", "<p>New words</p>");
    expect(screen.getByTitle("Saved report")).toHaveAttribute("srcdoc", "<p>Old words</p>");
    expect(calls.find((call) => call.cmd === "try_security_report")?.payload).toEqual({
      id: "2000-ab",
      ai: { provider: "openai", model: "eyes-1", url: "", key: null },
      reportAi: null,
      instructions: "Be brief.",
      normal: "Ruru's normal",
    });
    // An edit to either draft clears it.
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
    expect(await screen.findByText("No ended incidents with pictures yet.")).toBeInTheDocument();
    cleanup();
    await open(on, {
      security_past_incidents: () => {
        throw "Could not read the saved incidents.";
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the saved incidents.");
  });
});
