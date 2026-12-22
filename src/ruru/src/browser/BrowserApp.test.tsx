import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BrowserApp, { CAMERAS_RETRY_MS } from "./BrowserApp";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type Settings } from "../app/api";
import { resetBridge, type SignedInBrowser } from "../app/bridge";
import { INSTALL_POLL_MS } from "../app/updates";

const settings: Settings = { frigateUrl: "http://frigate:5000", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: { ...DEFAULT_MQTT_SETTINGS, passwordStorage: "keychain" }, layouts: {}, dynamicWalls: {} };
const now = Math.floor(Date.now() / 1000);
const phone: SignedInBrowser = { id: "a", name: "Safari on iPhone", current: true, lastUsed: now, until: now + 1000 };
const laptop: SignedInBrowser = { id: "b", name: "Chrome on Windows", current: false, lastUsed: now - 7300, until: now + 1000 };

/** What the server answers for each path: a value, or a status and message. */
type Answers = Record<string, (body: never) => unknown>;
class Failure {
  constructor(readonly status: number, readonly text: string) {}
}

let answers: Answers;
let calls: { path: string; body: unknown }[];

beforeEach(() => {
  window.history.replaceState(null, "", "/settings/frigate");
  calls = [];
  answers = {
    "sign-in": () => null,
    "sign-out": () => null,
    browsers: () => [phone, laptop],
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
    const result = answers[path] ? await answers[path](body) : new Failure(404, `No answer for ${path}`);
    return result instanceof Failure ? new Response(result.text, { status: result.status }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const at = (path: string) => window.history.replaceState(null, "", path);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pages = () => within(screen.getByRole("navigation", { name: "Settings pages" }));
const go = (name: RegExp) => fireEvent.click(pages().getByRole("link", { name }));
const title = (name: string) => screen.findByRole("heading", { level: 1, name });

describe("signing in", () => {
  let signedIn: boolean;
  beforeEach(() => {
    signedIn = false;
    answers["command/get_settings"] = () => (signedIn ? settings : new Failure(401, "Sign in first."));
    answers["sign-in"] = ({ password }: { password: string }) => {
      signedIn = password === "right";
      return signedIn ? null : new Failure(401, "The password is not right.");
    };
  });

  it("asks for the password, then opens the page at the address", async () => {
    at("/settings/home-assistant");
    render(<BrowserApp />);
    const field = await screen.findByLabelText("Remote access password");
    fireEvent.change(field, { target: { value: "wrong" } });
    press("Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("The password is not right.");
    expect(calls[calls.length - 1].body).toEqual({ password: "wrong", keep: false });
    fireEvent.change(field, { target: { value: "right" } });
    press("Sign in");
    expect(await title("Home Assistant")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings/home-assistant");
  });

  it("keeps this browser signed in when asked", async () => {
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Remote access password"), { target: { value: "right" } });
    fireEvent.click(screen.getByLabelText("Keep me signed in"));
    press("Sign in");
    await title("Frigate");
    expect(calls).toContainEqual({ path: "sign-in", body: { password: "right", keep: true } });
  });
});

describe("the pages", () => {
  it("lists them at Settings, with what each is set to", async () => {
    at("/settings");
    render(<BrowserApp />);
    expect(await title("Settings")).toBeInTheDocument();
    await screen.findByText("Connected, 2 cameras");
    expect(pages().getAllByRole("link").map((link) => [link.getAttribute("href"), link.textContent])).toEqual([
      ["/settings/frigate", "FrigateConnected, 2 cameras"],
      ["/settings/home-assistant", "Home AssistantOff"],
      ["/settings/appearance", "AppearanceDynamic wall off"],
      ["/settings/remote-access", "Remote access2 browsers signed in"],
      ["/settings/updates", "UpdatesRuru 1.2.3"],
    ]);
  });

  it("says when Frigate can't be reached, or isn't set up", async () => {
    answers["command/frigate_cameras"] = () => new Failure(422, "No route.");
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByText("Can’t connect")).toBeInTheDocument();
    unmount();
    answers["command/get_settings"] = () => ({ ...settings, frigateUrl: null });
    render(<BrowserApp />);
    expect(await screen.findByText("Not set up")).toBeInTheDocument();
  });

  it("gives each an address, which Back and Forward follow", async () => {
    render(<BrowserApp />);
    await title("Frigate");
    go(/^Appearance/);
    expect(await title("Appearance")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings/appearance");
    expect(document.title).toBe("Appearance · Ruru");
    expect(pages().getByRole("link", { name: /^Appearance/ })).toHaveAttribute("aria-current", "page");
    act(() => window.history.back());
    expect(await title("Frigate")).toBeInTheDocument();
    act(() => window.history.forward());
    expect(await title("Appearance")).toBeInTheDocument();
  });

  it("leaves a new tab to the browser", async () => {
    render(<BrowserApp />);
    await title("Frigate");
    const link = pages().getByRole("link", { name: /^Updates/ });
    // jsdom can't open one, so stop it there.
    link.parentElement!.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link, { metaKey: true });
    expect(window.location.pathname).toBe("/settings/frigate");
  });

  it("leaves out host controls, which need Ruru's computer", async () => {
    at("/settings/home-assistant");
    render(<BrowserApp />);
    await title("Home Assistant");
    expect(screen.getByText("The password is kept in the keychain on Ruru’s computer.")).toBeInTheDocument();
    expect(calls.map((call) => call.path)).not.toContain("command/host_controls_status");
  });

  it("saves, says so until the next change, and reads the settings again on the next page", async () => {
    answers["command/save_frigate_url"] = ({ url }: { url: string }) => ({ ...settings, frigateUrl: `${url}:5000` });
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Frigate URL"), { target: { value: "http://new" } });
    press("Save");
    expect(await screen.findByText("Saved. Ruru is using the new settings.")).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "command/save_frigate_url", body: { url: "http://new" } });
    const field = screen.getByLabelText("Frigate URL");
    expect(field).toHaveValue("http://new:5000");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    fireEvent.change(field, { target: { value: "http://other" } });
    expect(screen.queryByText(/^Saved/)).not.toBeInTheDocument();
    const read = () => calls.filter((call) => call.path === "command/get_settings").length;
    const before = read();
    go(/^Updates/);
    await title("Updates");
    expect(read()).toBe(before + 1);
  });

  it("leaves the next page alone when a save finishes after moving on", async () => {
    let finish: (settings: Settings) => void = () => {};
    answers["command/save_frigate_url"] = () => new Promise<Settings>((resolve) => (finish = resolve));
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Frigate URL"), { target: { value: "http://new" } });
    press("Save");
    await waitFor(() => expect(calls[calls.length - 1].path).toBe("command/save_frigate_url"));
    go(/^Home Assistant/);
    fireEvent.change(await screen.findByLabelText("Broker"), { target: { value: "typed" } });
    await act(async () => finish({ ...settings, frigateUrl: null }));
    // The list has what was saved.
    expect(await screen.findByText("Not set up")).toBeInTheDocument();
    expect(screen.getByLabelText("Broker")).toHaveValue("typed");
    expect(screen.queryByText(/^Saved/)).not.toBeInTheDocument();
  });

  it("keeps a save that finishes while the next page loads", async () => {
    let finish: (settings: Settings) => void = () => {};
    let load = () => {};
    answers["command/save_frigate_url"] = () => new Promise<Settings>((resolve) => (finish = resolve));
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Frigate URL"), { target: { value: "http://new" } });
    press("Save");
    await waitFor(() => expect(calls[calls.length - 1].path).toBe("command/save_frigate_url"));
    answers["command/get_settings"] = () => new Promise((resolve) => (load = () => resolve(settings)));
    go(/^Updates/);
    await act(async () => finish({ ...settings, frigateUrl: null }));
    expect(screen.queryByText(/^Saved/)).not.toBeInTheDocument();
    await act(async () => load());
    await title("Updates");
    expect(screen.getByText("Not set up")).toBeInTheDocument();
  });

  it("offers the Dynamic wall's choices once Frigate is back", async () => {
    const cameras = answers["command/frigate_cameras"];
    answers["command/frigate_cameras"] = () => new Failure(422, "No route.");
    at("/settings/appearance");
    vi.useFakeTimers();
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(CAMERAS_RETRY_MS));
    expect(screen.getByText("Can’t connect")).toBeInTheDocument();
    expect(screen.queryByLabelText("Garage")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Show stream info"));
    answers["command/frigate_cameras"] = cameras;
    await act(() => vi.advanceTimersByTimeAsync(CAMERAS_RETRY_MS));
    expect(screen.getByText("Connected, 2 cameras")).toBeInTheDocument();
    expect(screen.getByLabelText("Garage")).toBeInTheDocument();
    expect(screen.getByLabelText("Show stream info")).toBeChecked();
    const asked = calls.length;
    await act(() => vi.advanceTimersByTimeAsync(CAMERAS_RETRY_MS * 3));
    expect(calls).toHaveLength(asked);
  });

  it("clears a saved MQTT password from its field", async () => {
    answers["command/save_mqtt"] = () => settings;
    at("/settings/home-assistant");
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "secret" } });
    press("Save");
    await screen.findByText(/^Saved/);
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("offers the wall's cameras and objects for the Dynamic wall", async () => {
    answers["command/save_wall_options"] = () => null;
    answers["command/save_dynamic_wall"] = ({ options }: { options: Settings["wall"] }) => ({ ...settings, wall: options });
    at("/settings/appearance");
    render(<BrowserApp />);
    expect(await screen.findByLabelText("Dog")).toBeInTheDocument();
    expect(screen.getByLabelText("Garage")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Show stream info"));
    press("Save");
    await screen.findByText(/^Saved/);
    expect(calls).toContainEqual({ path: "command/save_wall_options", body: { options: { ...DEFAULT_WALL_OPTIONS, streamInfo: true } } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Dynamic wall" }));
    press("Save");
    expect(await screen.findByText("Dynamic wall on")).toBeInTheDocument();
  });

  it("offers to try again when Ruru can't be reached, at first and later", async () => {
    answers["command/get_settings"] = () => new Failure(502, "");
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    answers["command/get_settings"] = () => settings;
    press("Try again");
    await title("Frigate");
    answers["command/get_settings"] = () => new Failure(502, "");
    go(/^Updates/);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    answers["command/get_settings"] = () => settings;
    press("Try again");
    expect(await title("Updates")).toBeInTheDocument();
  });
});

describe("signing out", () => {
  it("signs this browser out, or says why it could not", async () => {
    answers["sign-out"] = () => new Failure(502, "");
    render(<BrowserApp />);
    await title("Frigate");
    press("Sign out");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    answers["sign-out"] = () => null;
    press("Sign out");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
  });

  it("asks for the password again when the session ends, keeping the address", async () => {
    render(<BrowserApp />);
    await title("Frigate");
    answers["command/test_frigate"] = () => new Failure(401, "Sign in first.");
    press("Test connection");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings/frigate");
  });

  it("lists the signed-in browsers and signs any of them out", async () => {
    at("/settings/remote-access");
    render(<BrowserApp />);
    await title("Remote access");
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Safari on iPhoneThis browserLast used just now.");
    expect(second).toHaveTextContent("Chrome on WindowsLast used 2 hours ago.");
    answers["sign-out-browser"] = () => new Failure(500, "Ruru couldn’t save this.");
    press("Sign out Chrome on Windows");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru couldn’t save this.");
    answers["sign-out-browser"] = () => [phone];
    press("Sign out Chrome on Windows");
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(calls[calls.length - 1]).toEqual({ path: "sign-out-browser", body: { id: "b" } });
    expect(screen.getByText("1 browser signed in")).toBeInTheDocument();
    press("Sign out this browser");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(calls[calls.length - 1].path).toBe("sign-out");
  });
});

describe("installing an update", () => {
  const reload = vi.fn();
  const install = async (states: unknown[]) => {
    answers["command/fake_update"] = () => null;
    answers["command/check_update"] = () => "2.0.0";
    answers["command/install_update"] = () => null;
    answers["command/install_state"] = () => states.shift();
    at("/settings/updates");
    render(<BrowserApp reload={reload} />);
    await title("Updates");
    press("Check for updates");
    const button = await screen.findByRole("button", { name: "Install and restart" });
    const polls = states.length;
    vi.useFakeTimers();
    fireEvent.click(button);
    await act(() => vi.advanceTimersByTimeAsync(INSTALL_POLL_MS * polls));
    vi.useRealTimers();
    expect(states).toEqual([]);
  };

  it("waits through the restart until it must sign in again", async () => {
    await install([{ state: "running" }, new Failure(502, ""), new Failure(401, "Sign in first.")]);
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
  });

  it("loads the new version's page when still signed in", async () => {
    await install([{ state: "running" }, new Failure(502, ""), { state: "idle" }]);
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it("shows why it failed", async () => {
    await install([{ state: "failed", message: "No space left." }]);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("No space left."));
    expect(reload).not.toHaveBeenCalled();
  });
});
