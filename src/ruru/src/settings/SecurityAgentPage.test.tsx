import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SecurityAgentPage from "./SecurityAgentPage";
import type { Assessment, SecurityAgent } from "../app/api";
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
};
const on: SecurityAgent = { ...off, enabled: true, running: true, connected: true, gotifyUrl: "https://gotify.local", gotifyTokenSaved: true };
const withAi: SecurityAgent = { ...on, aiProvider: "openai", aiModel: "eyes-1", aiKeySaved: true };
const high: Assessment = { at: 1000, threat: "high", confidence: "medium", seen: "Someone forces the door.", why: "It looks like a break-in.", model: "OpenAI (eyes-1)" };

async function open(agent: SecurityAgent, handlers: CommandHandlers = {}) {
  const calls = mockCommands({ security_agent: () => agent, security_past_incidents: () => [], security_on_this_computer: () => false, ...handlers });
  const onClose = vi.fn();
  render(<SecurityAgentPage cameras={["front_door", "garage"]} onClose={onClose} />);
  await screen.findByRole("checkbox", { name: "Turn on the security agent" });
  // Asked for once the page is up, so it does not land among a test's own calls.
  await waitFor(() => expect(calls.map((call) => call.cmd)).toContain("security_past_incidents"));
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
    expect(screen.getByText(/to OpenRouter and a company it picks/)).toBeInTheDocument();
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
    expect(calls[calls.length - 1]).toEqual({ cmd: "test_security_ai", payload: { ai: { provider: "openai", model: "eyes-1", url: "", key: null } } });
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
