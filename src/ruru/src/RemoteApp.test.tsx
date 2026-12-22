import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RemoteApp from "./RemoteApp";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type Settings } from "./app/api";
import { resetBridge } from "./app/bridge";
import { INSTALL_POLL_MS } from "./app/updates";

const settings: Settings = { frigateUrl: "http://frigate:5000", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: { ...DEFAULT_MQTT_SETTINGS, passwordStorage: "keychain" }, layouts: {}, dynamicWalls: {} };

/** What the server answers for each path: a value, or a status and message. */
type Answers = Record<string, (body: never) => unknown>;
class Failure {
  constructor(readonly status: number, readonly text: string) {}
}

let answers: Answers;
let calls: { path: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  answers = {
    "sign-in": () => null,
    "sign-out": () => null,
    "command/get_settings": () => settings,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: true }),
    "command/frigate_cameras": () => [
      { name: "front_yard", enabled: true, mainStream: "a", subStream: "b", trackedObjects: ["dog"] },
      { name: "garage", enabled: true, mainStream: "c", subStream: "d" },
    ],
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    const body = JSON.parse(init.body as string) as never;
    calls.push({ path, body });
    const result = answers[path] ? answers[path](body) : new Failure(404, `No answer for ${path}`);
    return result instanceof Failure ? new Response(result.text, { status: result.status }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const page = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("RemoteApp", () => {
  it("asks for the password, then opens Settings", async () => {
    let signedIn = false;
    answers["command/get_settings"] = () => (signedIn ? settings : new Failure(401, "Sign in first."));
    answers["sign-in"] = ({ password }: { password: string }) => {
      signedIn = password === "right";
      return signedIn ? null : new Failure(401, "The password is not right.");
    };
    render(<RemoteApp />);
    const field = await screen.findByLabelText("Remote access password");
    fireEvent.change(field, { target: { value: "wrong" } });
    page("Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("The password is not right.");
    fireEvent.change(field, { target: { value: "right" } });
    page("Sign in");
    expect(await screen.findByLabelText("Frigate URL")).toHaveValue("http://frigate:5000");
  });

  it("leaves out what can only be done on Ruru's computer", async () => {
    render(<RemoteApp />);
    await screen.findByRole("dialog", { name: "Settings" });
    expect(screen.queryByRole("button", { name: "Security agent" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remote access" })).not.toBeInTheDocument();
    page("Home Assistant");
    expect(screen.getByText("The password is kept in the keychain on Ruru’s computer.")).toBeInTheDocument();
    expect(calls.map((call) => call.path)).not.toContain("command/host_controls_status");
  });

  it("saves, says so, and reads the settings again next time", async () => {
    answers["command/save_frigate_url"] = ({ url }: { url: string }) => ({ ...settings, frigateUrl: url });
    render(<RemoteApp />);
    fireEvent.change(await screen.findByLabelText("Frigate URL"), { target: { value: "http://new:5000" } });
    page("Save");
    expect(await screen.findByRole("status")).toHaveTextContent("Saved. Ruru is using the new settings.");
    expect(calls).toContainEqual({ path: "command/save_frigate_url", body: { url: "http://new:5000" } });
    page("Change settings");
    expect(await screen.findByLabelText("Frigate URL")).toHaveValue("http://frigate:5000");
  });

  it("offers the wall's cameras and objects for the Dynamic wall", async () => {
    answers["command/save_wall_options"] = () => null;
    render(<RemoteApp />);
    await screen.findByRole("dialog", { name: "Settings" });
    page("Appearance");
    expect(await screen.findByLabelText("Dog")).toBeInTheDocument();
    expect(screen.getByLabelText("Garage")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Show stream info"));
    page("Save");
    expect(await screen.findByRole("status")).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "command/save_wall_options", body: { options: { ...DEFAULT_WALL_OPTIONS, streamInfo: true } } });
  });

  it("closes without saving, and signs out", async () => {
    render(<RemoteApp />);
    await screen.findByRole("dialog", { name: "Settings" });
    page("Close Settings");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    page("Sign out");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(calls[calls.length - 1].path).toBe("sign-out");
  });

  it("goes back to signing in when the session ends", async () => {
    render(<RemoteApp />);
    await screen.findByRole("dialog", { name: "Settings" });
    answers["command/test_frigate"] = () => new Failure(401, "Sign in first.");
    page("Test connection");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers to try again when Ruru can't be reached", async () => {
    answers["command/get_settings"] = () => new Failure(502, "");
    render(<RemoteApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    answers["command/get_settings"] = () => settings;
    page("Try again");
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();
  });

  it("installs an update and waits through the restart until it must sign in again", async () => {
    const states = [{ state: "running" }, new Failure(502, ""), new Failure(401, "Sign in first.")];
    answers["command/fake_update"] = () => null;
    answers["command/check_update"] = () => "2.0.0";
    answers["command/install_update"] = () => null;
    answers["command/install_state"] = () => states.shift();
    render(<RemoteApp />);
    await screen.findByRole("dialog", { name: "Settings" });
    page("Updates");
    page("Check for updates");
    const install = await screen.findByRole("button", { name: "Install and restart" });
    vi.useFakeTimers();
    fireEvent.click(install);
    await act(() => vi.advanceTimersByTimeAsync(INSTALL_POLL_MS * 3));
    vi.useRealTimers();
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(states).toEqual([]);
  });

  it("shows why an install failed", async () => {
    answers["command/fake_update"] = () => null;
    answers["command/check_update"] = () => "2.0.0";
    answers["command/install_update"] = () => null;
    answers["command/install_state"] = () => ({ state: "failed", message: "No space left." });
    render(<RemoteApp />);
    await screen.findByRole("dialog", { name: "Settings" });
    page("Updates");
    page("Check for updates");
    const install = await screen.findByRole("button", { name: "Install and restart" });
    vi.useFakeTimers();
    fireEvent.click(install);
    await act(() => vi.advanceTimersByTimeAsync(INSTALL_POLL_MS));
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("No space left."));
  });
});
