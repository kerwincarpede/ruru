import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAMERAS_RETRY_MS, SETTINGS_MS } from "./useAdmin";
import BrowserApp from "./BrowserApp";
import { RETRY_MS } from "./Lone";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type Device, type HostControlsStatus, type People, type PersonInput, type RemoteAccess, type SecurityAgent, type Settings } from "../app/api";
import { resetBridge } from "../app/bridge";
import { INSTALL_POLL_MS } from "../app/updates";
import { startLayout } from "./layout";

const settings: Settings = { frigateUrl: "http://frigate:5000", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: { ...DEFAULT_MQTT_SETTINGS, passwordStorage: "keychain" }, layouts: {}, dynamicWalls: {} };
const now = Math.floor(Date.now() / 1000);
const phone: Device = { id: "a", name: "Safari on iPhone", current: true, lastUsed: now, until: now + 1000 };
const laptop: Device = { id: "b", name: "Chrome on Windows", current: false, lastUsed: now - 7300, until: now + 1000 };

const host: HostControlsStatus = { supported: true, enabled: true, connected: true, cleanupPending: false, message: null, rebootEnabled: true, rebootAvailable: false, rebootCanAuthorise: true, rebootMessage: "Reboot requires authorisation." };
const agent: SecurityAgent = {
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
  aiProvider: "claude-code",
  aiModel: "sonnet",
  aiUrl: "",
  aiKeySaved: false,
  instructions: "",
  defaultInstructions: "",
  normal: "",
  defaultNormal: "",
  assessments: 0,
  assessmentLimit: 30,
  report: { ownAi: false, aiProvider: "none", aiModel: "", aiUrl: "", aiKeySaved: false, instructions: "", defaultInstructions: "", gotify: true, homeAssistant: true, email: false, mailHost: "", mailPort: 0, mailSecurity: "tls", mailUsername: "", mailPasswordSaved: false, mailFrom: "", mailTo: "", keepDays: 30, reviewer: "", defaultReviewer: "claude-opus-5-6", targets: ["All cameras"], target: "All cameras", minutes: 10 },
  home: { url: "", tokenSaved: false, entities: [], alarm: "", cameras: [], checks: 0, checkLimit: 60 },
};
const remote: RemoteAccess = { enabled: true, address: "https://ruru.example.net", port: 8791, proxy: "10.0.3.7", passwordSet: true, running: true, error: null, certificate: null, certificatePath: null, certificateName: "ruru.internal" };

const everyone: People = {
  remote: true,
  alerts: true,
  people: [
    { id: "owner", name: "Alex", access: "admin", owner: true, gotifyUrl: "https://gotify.local", gotifyTokenSaved: true, gotifyError: null, devices: [phone, laptop] },
    { id: "s", name: "Sam", access: "incidents", owner: false, gotifyUrl: "", gotifyTokenSaved: false, gotifyError: null, devices: [] },
  ],
};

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
    session: () => ({ name: "Alex", access: "admin" }),
    "command/people": () => everyone,
    "command/get_settings": () => settings,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: true }),
    "command/host_controls_status": () => host,
    "command/security_agent": () => agent,
    "command/security_reports": () => [{ id: "7", title: "Person at the gate", created: 2000, finished: true, threat: "high" }],
    "command/security_past_incidents": () => [],
    "command/remote_access": () => remote,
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
const title = (name: string) => screen.findByRole("heading", { level: 2, name });
const inSettings = () => within(screen.getByRole("dialog", { name: "Settings" }));

describe("signing in", () => {
  let signedIn: boolean;
  beforeEach(() => {
    signedIn = false;
    answers.session = () => (signedIn ? { name: "Alex", access: "admin" } : new Failure(401, "Sign in first."));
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
    const submit = screen.getByRole("button", { name: "Sign in" });
    submit.focus();
    fireEvent.click(submit);
    const keep = screen.getByLabelText("Keep me signed in");
    expect(keep).toBeDisabled();
    expect(field).toHaveAttribute("readonly");
    expect(await screen.findByRole("alert")).toHaveTextContent("The password is not right.");
    expect(keep).toBeEnabled();
    expect(field).not.toHaveAttribute("readonly");
    expect(field).toHaveFocus();
    expect(calls[calls.length - 1].body).toEqual({ password: "wrong", keep: true });
    fireEvent.change(field, { target: { value: "right" } });
    press("Sign in");
    expect(await title("Home Assistant")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings/home-assistant");
  });

  it("signs in for 12 hours when Keep me signed in is not ticked", async () => {
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Remote access password"), { target: { value: "right" } });
    const keep = screen.getByLabelText("Keep me signed in");
    expect(keep).toBeChecked();
    fireEvent.click(keep);
    press("Sign in");
    await title("Frigate");
    expect(calls).toContainEqual({ path: "sign-in", body: { password: "right", keep: false } });
  });
});

describe("the pages", () => {
  it("lists them at Settings, with what each is set to", async () => {
    at("/settings");
    render(<BrowserApp />);
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    await screen.findByText("Connected, 2 cameras");
    await screen.findByText("On, reboot not approved");
    await screen.findByText("2 people");
    expect(pages().getAllByRole("link").map((link) => [link.getAttribute("href"), link.textContent])).toEqual([
      ["/settings/security-agent", "Security agentOn, Claude Code"],
      ["/settings/people", "People2 people"],
      ["/settings/home-assistant", "Home AssistantOff"],
      ["/settings/frigate", "FrigateConnected, 2 cameras"],
      ["/settings/appearance", "AppearanceDynamic wall off"],
      ["/settings/remote-access", "Remote accessOn"],
      ["/settings/host-controls", "Host controlsOn, reboot not approved"],
      ["/settings/updates", "UpdatesRuru 1.2.3"],
    ]);
  });

  it("asks how the services are doing only for that list, again each time it opens", async () => {
    const asked = () => calls.filter(({ path }) => path === "command/host_controls_status").length;
    const section = (name: string) => fireEvent.click(within(screen.getByRole("navigation", { name: "Ruru" })).getByRole("link", { name }));
    at("/wall");
    render(<BrowserApp />);
    await screen.findByRole("group", { name: "Cameras on the wall" });
    expect(asked()).toBe(0);
    section("Settings");
    await screen.findByText("On, reboot not approved");
    expect(asked()).toBe(1);
    section("Wall");
    await screen.findByRole("group", { name: "Cameras on the wall" });
    answers["command/host_controls_status"] = () => ({ ...host, enabled: false });
    section("Settings");
    expect(await screen.findByRole("link", { name: "Host controlsOff" })).toBeInTheDocument();
    expect(asked()).toBe(2);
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

  it("gives each an address, and Back closes them all", async () => {
    at("/wall");
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("link", { name: "Settings" }));
    await title("Security agent");
    go(/^Appearance/);
    expect(await title("Appearance")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings/appearance");
    expect(document.title).toBe("Appearance · Ruru");
    expect(pages().getByRole("link", { name: /^Appearance/ })).toHaveAttribute("aria-current", "page");
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.location.pathname).toBe("/wall");
    expect(document.title).toBe("Wall · Ruru");
    act(() => window.history.forward());
    expect(await title("Appearance")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(window.location.pathname).toBe("/wall"));
  });

  it("goes from the list to a page and back on a phone", async () => {
    vi.stubGlobal("innerWidth", 390);
    const stop = startLayout();
    at("/");
    render(<BrowserApp />);
    const settingsLink = await screen.findByRole("link", { name: "Settings" });
    fireEvent.click(settingsLink);
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings");
    await screen.findByText("Dynamic wall off");
    go(/^Appearance/);
    expect(await inSettings().findByRole("heading", { level: 2, name: "Appearance" })).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/settings"));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.location.pathname).toBe("/");
    stop();
  });

  it("closes at once after going back to a list opened at its address", async () => {
    vi.stubGlobal("innerWidth", 390);
    const stop = startLayout();
    at("/settings");
    render(<BrowserApp />);
    await screen.findByText("Dynamic wall off");
    go(/^Appearance/);
    const back = await screen.findByRole("button", { name: "Back to Settings" });
    await waitFor(() => expect(back).toHaveFocus());
    fireEvent.click(back);
    await waitFor(() => expect(pages().getByRole("link", { name: /^Appearance/ })).toHaveFocus());
    expect(window.location.pathname).toBe("/settings");
    press("Close settings");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.location.pathname).toBe("/");
    stop();
  });

  it("puts no focus in the list when a page is opened at its address", async () => {
    render(<BrowserApp />);
    await title("Frigate");
    for (const link of pages().getAllByRole("link")) expect(link).not.toHaveFocus();
  });

  it("leaves a new tab to the browser", async () => {
    render(<BrowserApp />);
    await title("Frigate");
    const link = pages().getByRole("link", { name: /^Updates/ });
    link.parentElement!.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link, { metaKey: true });
    expect(window.location.pathname).toBe("/settings/frigate");
  });

  it("leaves out the services only the Ubuntu .deb has", async () => {
    answers["command/app_info"] = () => ({ name: "Ruru", version: "1.2.3", securityAgent: false });
    at("/settings/home-assistant");
    render(<BrowserApp />);
    await title("Home Assistant");
    expect(screen.getByText("The password is kept in the keychain on Ruru’s computer.")).toBeInTheDocument();
    expect(pages().queryByRole("link", { name: /^(Host controls|Security agent)/ })).not.toBeInTheDocument();
    expect(calls.map((call) => call.path)).not.toContain("command/host_controls_status");
  });

  it("saves, says so until the next change, and reads the settings again on the next page", async () => {
    answers["command/save_frigate_url"] = ({ url }: { url: string }) => ({ ...settings, frigateUrl: `${url}:5000` });
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Frigate URL"), { target: { value: "http://new" } });
    press("Save");
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "command/save_frigate_url", body: { url: "http://new" } });
    const field = screen.getByLabelText("Frigate URL");
    expect(field).toHaveValue("http://new:5000");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    fireEvent.change(field, { target: { value: "http://other" } });
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    press("Discard");
    expect(screen.getByLabelText("Frigate URL")).toHaveValue("http://new:5000");
    fireEvent.change(screen.getByLabelText("Frigate URL"), { target: { value: "http://other" } });
    const read = () => calls.filter((call) => call.path === "command/get_settings").length;
    const before = read();
    go(/^Updates/);
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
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
    answers["command/get_settings"] = () => ({ ...settings, wall: { ...settings.wall, dynamicWall: true } });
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
    const asked = () => calls.filter(({ path }) => path === "command/frigate_cameras").length;
    const before = asked();
    await act(() => vi.advanceTimersByTimeAsync(CAMERAS_RETRY_MS * 3));
    expect(asked()).toBe(before);
  });

  it("follows a change made somewhere else on an open page, but not where something was changed here", async () => {
    at("/settings/appearance");
    vi.useFakeTimers();
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole("switch", { name: "Show stream info" }));
    answers["command/get_settings"] = () => ({ ...settings, wall: { ...settings.wall, dynamicWall: true } });
    await act(() => vi.advanceTimersByTimeAsync(SETTINGS_MS));
    expect(screen.getByRole("switch", { name: "Dynamic wall" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Show stream info" })).toBeChecked();
    expect(screen.getByText("Dynamic wall on")).toBeInTheDocument();
  });

  it("never lets an answer from before a save undo it", async () => {
    vi.useFakeTimers();
    answers["command/save_frigate_url"] = () => ({ ...settings, frigateUrl: "http://new:5000" });
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    let late = () => {};
    answers["command/get_settings"] = () => new Promise((resolve) => (late = () => resolve(settings)));
    await act(() => vi.advanceTimersByTimeAsync(SETTINGS_MS));
    fireEvent.change(screen.getByLabelText("Frigate URL"), { target: { value: "http://new:5000" } });
    press("Save");
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => late());
    expect(screen.getByLabelText("Frigate URL")).toHaveValue("http://new:5000");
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
    const dynamic = await screen.findByRole("switch", { name: "Dynamic wall" });
    fireEvent.click(dynamic);
    expect(await screen.findByLabelText("Dog")).toBeInTheDocument();
    expect(screen.getByLabelText("Garage")).toBeInTheDocument();
    fireEvent.click(dynamic);
    fireEvent.click(screen.getByLabelText("Show stream info"));
    press("Save");
    await screen.findByText(/^Saved/);
    expect(calls).toContainEqual({ path: "command/save_wall_options", body: { options: { ...DEFAULT_WALL_OPTIONS, streamInfo: true } } });
    fireEvent.click(screen.getByRole("switch", { name: "Dynamic wall" }));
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
    expect(await inSettings().findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    answers["command/get_settings"] = () => settings;
    press("Try again");
    expect(await title("Updates")).toBeInTheDocument();
  });
});

describe("Ruru out of reach at the start", () => {
  it("tries again by itself until Ruru is back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { session } = answers;
    answers.session = () => new Failure(502, "");
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    answers.session = session;
    await act(() => vi.advanceTimersByTimeAsync(RETRY_MS));
    await title("Frigate");
  });
});

describe("signing out", () => {
  it("signs this browser out, or says why it could not", async () => {
    answers["sign-out"] = () => new Failure(502, "");
    render(<BrowserApp />);
    await title("Frigate");
    press("Sign out");
    expect(await screen.findAllByText(/^Ruru can’t be reached/)).not.toHaveLength(0);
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
});

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const dialogs = () => screen.getAllByRole("dialog");
const dialog = () => within(dialogs()[dialogs().length - 1]);

describe("host controls", () => {
  beforeEach(() => at("/settings/host-controls"));

  it("approves reboot with both passwords, and keeps asking until they are right", async () => {
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve reboot" }));
    const approve = dialog().getByRole("button", { name: "Approve" });
    type("Remote access password", "wrong");
    expect(approve).toBeDisabled();
    type("Administrator password", "admin");
    answers["confirmed/approve_host_reboot"] = () => new Failure(403, "The password is not right.");
    fireEvent.click(approve);
    const password = screen.getByLabelText("Remote access password");
    const administrator = screen.getByLabelText("Administrator password");
    expect(password).toHaveAttribute("readonly");
    expect(administrator).toHaveAttribute("readonly");
    expect(await dialog().findByRole("alert")).toHaveTextContent("The password is not right.");
    expect(administrator).toHaveValue("");
    expect(password).not.toHaveAttribute("readonly");
    expect(administrator).not.toHaveAttribute("readonly");

    type("Remote access password", "right");
    expect(dialog().queryByRole("alert")).not.toBeInTheDocument();
    type("Administrator password", "admin");
    answers["confirmed/approve_host_reboot"] = () => ({ ...host, rebootAvailable: true, rebootCanAuthorise: false, rebootMessage: null });
    answers["command/host_controls_status"] = answers["confirmed/approve_host_reboot"];
    fireEvent.click(approve);
    expect(await screen.findByText("Host reboot enabled")).toBeInTheDocument();
    expect(dialogs()).toHaveLength(1);
    expect(calls).toContainEqual({ path: "confirmed/approve_host_reboot", body: { password: "right", args: { administratorPassword: "admin" } } });
  });

  it("changes the rest without a password", async () => {
    const off = { ...host, enabled: false, connected: false };
    answers["command/set_host_reboot"] = () => ({ ...host, rebootEnabled: false });
    answers["command/disable_host_controls"] = () => {
      answers["command/host_controls_status"] = () => off;
      return off;
    };
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("switch", { name: "Enable host reboot" }));
    await waitFor(() => expect(calls).toContainEqual({ path: "command/set_host_reboot", body: { enabled: false } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Disable host controls" })).toBeEnabled());
    press("Disable host controls");
    expect(await screen.findByRole("button", { name: "Enable host controls" })).toBeInTheDocument();
    expect(pages().getByRole("link", { name: /^Host controls/ })).toHaveTextContent("Host controlsOff");
    expect(dialogs()).toHaveLength(1);
  });

  it("tests the account and turns them on, then waits for Ruru to restart", async () => {
    answers["command/host_controls_status"] = () => ({ ...host, enabled: false, connected: false, rebootEnabled: false });
    answers["command/get_settings"] = () => ({ ...settings, mqtt: { ...settings.mqtt, enabled: true } });
    answers["command/test_host_controls"] = () => null;
    answers["command/enable_host_controls"] = () => null;
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Enable host controls" }));
    press("Test host controls connection");
    expect(await screen.findByText("Connected with Ruru’s Home Assistant account.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Let Ruru manage its user service" }));
    press("Enable and restart Ruru");
    expect(await screen.findByText(/^Ruru is restarting/)).toBeInTheDocument();
    const credentials = { shared: true, username: "", password: "" };
    expect(calls).toContainEqual({ path: "command/enable_host_controls", body: { credentials, consent: true } });
  });

  it("says where they are not available", async () => {
    answers["command/host_controls_status"] = () => ({ ...host, supported: false, enabled: false });
    render(<BrowserApp />);
    expect(await screen.findByText(/^Host controls need/)).toBeInTheDocument();
  });
});

describe("the security agent", () => {
  it("saves without the password again, and downloads a report to this browser", async () => {
    answers["command/save_security_agent"] = () => {
      answers["command/security_agent"] = () => ({ ...agent, aiProvider: "openai" });
      return { ...agent, aiProvider: "openai" };
    };
    answers["command/security_report"] = () => "<p>report</p>";
    const saved: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:report", revokeObjectURL: () => {} }));
    at("/settings/security-agent");
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Saved reports" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Download: Person at the gate/ }));
    await waitFor(() => expect(saved).toEqual(["Ruru Person at the gate.html"]));
    click.mockRestore();
    press("What to watch");
    expect(window.location.search).toBe("?part=watch");
    fireEvent.click(screen.getByRole("checkbox", { name: "Detections" }));
    press("Save");
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(pages().getByRole("link", { name: /^Security agent/ })).toHaveTextContent("On, OpenAI");
    expect(calls.find(({ path }) => path === "command/save_security_agent")?.body).toMatchObject({ input: { detections: true } });
    expect(screen.getByRole("button", { name: "What to watch" })).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the part the address names, and asks before unsaved changes are lost", async () => {
    at("/settings/security-agent?part=ai");
    render(<BrowserApp />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "other" } });
    go(/^Updates/);
    fireEvent.click(await screen.findByRole("button", { name: "Stay" }));
    press("Discard");
    expect(screen.queryByText(/^Unsaved/)).not.toBeInTheDocument();
    go(/^Updates/);
    await title("Updates");
  });
});

describe("people", () => {
  beforeEach(() => at("/settings/people"));

  it("signs devices out, this one too", async () => {
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Alex" }));
    const [first, second] = within(await screen.findByRole("list", { name: "Devices of Alex" })).getAllByRole("listitem");
    expect(first).toHaveTextContent("Safari on iPhoneThis browserLast used just now.");
    expect(second).toHaveTextContent("Chrome on WindowsLast used 2 hours ago.");
    answers["command/sign_out_device"] = () => new Failure(422, "Ruru couldn’t save this.");
    press("Sign out Chrome on Windows");
    expect(await inSettings().findByRole("alert")).toHaveTextContent("Ruru couldn’t save this.");
    const left = { ...everyone, people: [{ ...everyone.people[0], devices: [phone] }, everyone.people[1]] };
    answers["command/sign_out_device"] = () => left;
    answers["command/people"] = () => left;
    press("Sign out Chrome on Windows");
    await waitFor(() => expect(inSettings().getAllByRole("listitem")).toHaveLength(1));
    expect(calls).toContainEqual({ path: "command/sign_out_device", body: { id: "b" } });
    press("Sign out this browser");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    expect(calls.some(({ path }) => path === "sign-out")).toBe(true);
  });

  it("asks for the password before it adds or removes someone, or adds a device", async () => {
    answers["confirmed/save_person"] = ({ password, args }: { password: string; args: { input: PersonInput } }) =>
      password === "right" ? { ...everyone, people: [...everyone.people, { ...everyone.people[1], id: "k", name: args.input.name }] } : new Failure(403, "The password is not right.");
    answers["confirmed/remove_person"] = () => ({ ...everyone, people: [everyone.people[0]] });
    answers["confirmed/add_device"] = () => ({ link: "https://ruru.example.net/device#abc", until: now + 600 });
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a person" }));
    type("Name", "Kim");
    expect(dialog().getByRole("button", { name: "Save" })).toBeDisabled();
    type("Remote access password", "wrong");
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    expect(await dialog().findByRole("alert")).toHaveTextContent("The password is not right.");
    type("Remote access password", "right");
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(dialogs()).toHaveLength(1));
    const input = { id: null, name: "Kim", access: "incidents", gotify: { url: "", token: null } };
    expect(calls).toContainEqual({ path: "confirmed/save_person", body: { password: "right", args: { input } } });

    press("Sam");
    press("Add a device for Sam");
    type("Remote access password", "right");
    fireEvent.click(dialog().getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("img", { name: /^QR code/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Link")).toHaveValue("https://ruru.example.net/device#abc");
    fireEvent.click(dialog().getByRole("button", { name: "Close" }));

    press("Remove Sam");
    type("Remote access password", "right");
    fireEvent.click(dialog().getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContainEqual({ path: "confirmed/remove_person", body: { password: "right", args: { id: "s" } } }));
  });
});

describe("adding this device", () => {
  it("signs in once asked, and takes the code out of the address", async () => {
    at("/device#abc");
    let known = false;
    answers.session = () => (known ? { name: "Alex", access: "admin" } : new Failure(401, "Sign in first."));
    answers["use-code"] = () => {
      known = true;
      return null;
    };
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "Add this device" });
    expect(calls).toEqual([]);
    press("Sign in");
    await screen.findByRole("navigation", { name: "Ruru" });
    expect(calls[0]).toEqual({ path: "use-code", body: { code: "abc" } });
    expect(window.location.href).toMatch(/\/$/);
  });

  it("reads the code of another link pasted into the same tab", async () => {
    at("/device#abc");
    answers["use-code"] = () => new Failure(410, "This code has been used or has expired. Ask for a new one.");
    render(<BrowserApp />);
    press("Sign in");
    await screen.findByRole("alert");
    window.location.hash = "#def";
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    press("Sign in");
    await screen.findByRole("alert");
    expect(calls.map((call) => call.body)).toEqual([{ code: "abc" }, { code: "def" }]);
  });

  it("says when the code was used or is missing", async () => {
    at("/device#abc");
    answers["use-code"] = () => new Failure(410, "This code has been used or has expired. Ask for a new one.");
    const { unmount } = render(<BrowserApp />);
    press("Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("has been used or has expired");
    answers.session = () => new Failure(401, "Sign in first.");
    press("Open Ruru");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
    unmount();
    at("/device");
    render(<BrowserApp />);
    expect(screen.getByRole("alert")).toHaveTextContent("no code in it");
  });
});

describe("remote access", () => {
  beforeEach(() => at("/settings/remote-access"));

  it("warns before a new address or proxy, asks for the password, then says where to go", async () => {
    answers["confirmed/save_remote_access"] = ({ args }: { args: { input: object } }) => ({ ...remote, ...args.input });
    render(<BrowserApp />);
    expect(await screen.findByRole("note")).toHaveTextContent("only put it right on Ruru’s computer");
    type("Address", "https://wall.example.net");
    press("Save");
    expect(dialog().getByText(/only put it right on Ruru’s computer/)).toBeInTheDocument();
    type("Remote access password", "right");
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("link", { name: "https://wall.example.net" })).toBeInTheDocument();
    expect(calls).toContainEqual({
      path: "confirmed/save_remote_access",
      body: { password: "right", args: { input: { enabled: true, address: "https://wall.example.net", port: 8791, proxy: "10.0.3.7", password: null } } },
    });
  });

  it("warns that turning it off shuts this browser out", async () => {
    answers["confirmed/save_remote_access"] = () => ({ ...remote, enabled: false });
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("switch", { name: "Change settings from a browser" }));
    press("Save");
    expect(dialog().getByText(/^Every browser loses Ruru/)).toBeInTheDocument();
    type("Remote access password", "right");
    fireEvent.click(dialog().getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText(/^Remote access is off/)).toBeInTheDocument();
  });

  it("says to sign in again after a new password", async () => {
    answers["confirmed/save_remote_access"] = () => remote;
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "another long password" } });
    press("Save");
    type("Remote access password", "right");
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved. Sign in with the new password.")).toBeInTheDocument();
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
    await waitFor(() => expect(inSettings().getByRole("alert")).toHaveTextContent("No space left."));
    expect(reload).not.toHaveBeenCalled();
  });
});
