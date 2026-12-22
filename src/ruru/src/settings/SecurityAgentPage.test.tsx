import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SecurityAgentPage from "./SecurityAgentPage";
import type { SecurityAgent } from "../app/api";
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
};
const on: SecurityAgent = { ...off, enabled: true, running: true, connected: true, gotifyUrl: "https://gotify.local", gotifyTokenSaved: true };

async function open(agent: SecurityAgent, handlers: CommandHandlers = {}) {
  const calls = mockCommands({ security_agent: () => agent, ...handlers });
  const onClose = vi.fn();
  render(<SecurityAgentPage cameras={["front_door", "garage"]} onClose={onClose} />);
  await screen.findByRole("checkbox", { name: "Turn on the security agent" });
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
});
