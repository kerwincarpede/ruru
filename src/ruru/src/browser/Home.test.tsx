import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentItem, type RuruStatus } from "../app/api";
import { resetBridge } from "../app/bridge";
import { RELEASE_MS, STATUS_MS } from "./Home";
import { CAMERAS_RETRY_MS } from "./AdminApp";
import BrowserApp from "./BrowserApp";

const settings = { frigateUrl: "http://f", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const gate: IncidentItem = { id: "1000-ab", title: "Person at the gate", started, ended: started + 300, recent: false, cameras: ["front_gate"], threat: "high", picture: null, summary: "", response: null, doing: null };
const answered = (id: string): IncidentItem => ({ ...gate, id, title: `Cat ${id}`, threat: "none", response: "dismissed" });
const good: RuruStatus = {
  version: "1.2.3",
  up: 50_400,
  wall: { reported: true, cameras: 2, shown: true, streams: true, problems: [], recovered: [] },
  homeAssistant: true,
  agent: { enabled: true, running: true, connected: true, analysis: true, message: null },
};

let answers: Record<string, () => unknown>;
let calls: string[];

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  calls = [];
  answers = {
    session: () => ({ name: "Alex", access: "admin" }),
    "command/get_settings": () => settings,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: true }),
    "command/frigate_cameras": () => [],
    "command/security_incidents": () => [answered("a"), answered("b")],
    "command/ruru_status": () => good,
    "command/fake_update": () => null,
    "command/check_update": () => null,
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.replace("/api/", "");
    calls.push(path);
    const result = answers[path]?.();
    return result === undefined ? new Response(`No answer for ${path}`, { status: 422 }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const status = () => within(screen.getByRole("list", { name: "Status" }));

describe("Home", () => {
  it("says that everything is well", async () => {
    render(<BrowserApp />);
    expect(await heading("Ruru is running")).toBeInTheDocument();
    expect(await screen.findByText("2 cameras on the wall. Everything is well")).toBeInTheDocument();
    expect(await status().findByText("Up to date")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Unanswered incident" })).not.toBeInTheDocument();
    expect(document.title).toBe("Home · Ruru");
    expect(within(screen.getByRole("navigation", { name: "Ruru" })).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "true");
  });

  it("shows the newest unanswered incident and three recent ones", async () => {
    const report = { ...gate, id: "r", title: "The last hour", recent: true };
    answers["command/security_incidents"] = () => [report, answered("a"), gate, { ...gate, id: "older" }];
    render(<BrowserApp />);
    const now = await screen.findByRole("region", { name: "Unanswered incident" });
    expect(now).toHaveTextContent("High threat");
    expect(within(now).getByRole("heading", { level: 2, name: "Person at the gate" })).toBeInTheDocument();
    expect(within(now).getByRole("heading", { level: 3, name: "1 more without an answer" })).toBeInTheDocument();
    expect(within(now).getByRole("link", { name: "See what happened" })).toHaveAttribute("href", "/incidents/1000-ab");
    expect(within(screen.getByRole("list", { name: "Recent incidents" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByText(/Everything is well/)).not.toBeInTheDocument();
  });

  it("puts what goes on now first, with what Ruru is doing", async () => {
    answers["command/security_incidents"] = () => [gate, { ...gate, id: "now", title: "Van outside", ended: null, threat: null, doing: { what: "pictures", since: started, pictures: 0 } }];
    render(<BrowserApp />);
    const now = await screen.findByRole("region", { name: "Unanswered incident" });
    for (const part of ["Van outside", "Not assessed yet", "Happening now", "Getting pictures", "Getting the first picture…"]) expect(now).toHaveTextContent(part);
    expect(screen.getByRole("link", { name: /^Incidents/ })).toHaveTextContent("2 without an answer");
  });

  it("shows the last 24 hours, and has nothing to show without incidents", async () => {
    answers["command/security_incidents"] = () => [];
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByText("There have been no incidents.")).toBeInTheDocument();
    unmount();
    answers["command/security_incidents"] = () => [answered("a"), { ...answered("old"), started: started - 200_000, ended: started - 199_000 }];
    render(<BrowserApp />);
    const day = within(await screen.findByRole("region", { name: "Last 24 hours" }));
    expect(day.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/incidents/a"]);
  });

  it("lights an incident everywhere when it is pointed at", async () => {
    render(<BrowserApp />);
    const row = within(await screen.findByRole("list", { name: "Recent incidents" })).getAllByRole("link")[0];
    fireEvent.focus(row);
    expect(document.querySelectorAll('.is-lit[data-incident="a"]').length).toBeGreaterThan(1);
    fireEvent.focus(screen.getByRole("heading", { level: 1 }));
    expect(document.querySelector(".is-lit")).toBeNull();
  });

  it("says what needs attention", async () => {
    answers["command/ruru_status"] = () => ({ ...good, homeAssistant: false, wall: { ...good.wall, problems: ["garage"] } });
    answers["command/check_update"] = () => "2.0.0";
    render(<BrowserApp />);
    expect(await heading("Ruru needs attention")).toBeInTheDocument();
    expect(status().getByText("Garage camera").parentElement).toHaveTextContent("Not playing");
    expect(status().getByText("Not connected")).toBeInTheDocument();
    const problems = within(screen.getByRole("list", { name: "Problems" }));
    expect(problems.getByRole("link", { name: "Open Home Assistant settings" })).toHaveAttribute("href", "/settings/home-assistant");
    expect(await status().findByText("2.0.0 is ready to install")).toBeInTheDocument();
    expect(status().getByRole("link", { name: "Ruru 1.2.3" })).toHaveAttribute("href", "/settings/updates");
  });

  it("never says that all is well when it can't tell", async () => {
    delete answers["command/ruru_status"];
    render(<BrowserApp />);
    expect(await heading("Ruru needs attention")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("No answer for command/ruru_status");
  });

  it("does not say that all is well while no camera is showing", async () => {
    answers["command/ruru_status"] = () => ({ ...good, wall: { ...good.wall, streams: false } });
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByText("The wall’s streams are stopped, so no camera is showing")).toBeInTheDocument();
    unmount();
    answers["command/ruru_status"] = () => ({ ...good, wall: { ...good.wall, shown: false } });
    render(<BrowserApp />);
    expect(await screen.findByText("Ruru’s window is hidden, so no camera is showing")).toBeInTheDocument();
  });

  it("keeps up with new releases and with an update while it stays open", async () => {
    vi.useFakeTimers();
    answers["command/check_update"] = () => "2.0.0";
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(status().getByText("2.0.0 is ready to install")).toBeInTheDocument();
    answers["command/check_update"] = () => "2.1.0";
    await act(() => vi.advanceTimersByTimeAsync(RELEASE_MS + 2 * STATUS_MS));
    expect(status().getByText("2.1.0 is ready to install")).toBeInTheDocument();
    answers["command/check_update"] = () => null;
    answers["command/ruru_status"] = () => ({ ...good, version: "2.1.0" });
    await act(() => vi.advanceTimersByTimeAsync(2 * STATUS_MS));
    expect(status().getByText("Ruru 2.1.0").closest("li")).toHaveTextContent("Up to date");
  });

  it("asks again after a check on the Updates page", async () => {
    render(<BrowserApp />);
    await screen.findByText("Up to date");
    fireEvent.click(status().getByRole("link", { name: "Ruru 1.2.3" }));
    answers["command/check_update"] = () => "2.0.0";
    fireEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    await screen.findByRole("button", { name: "Install and restart" });
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByText("2.0.0 is ready to install")).toBeInTheDocument();
  });

  it("asks Frigate again until it answers", async () => {
    vi.useFakeTimers();
    delete answers["command/frigate_cameras"];
    render(<BrowserApp />);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(status().getByText("Can’t connect")).toBeInTheDocument();
    answers["command/frigate_cameras"] = () => [];
    await act(() => vi.advanceTimersByTimeAsync(CAMERAS_RETRY_MS));
    expect(status().queryByText("Can’t connect")).not.toBeInTheDocument();
  });

  it("checks for updates once while the pages change, and leaves out incidents without the agent", async () => {
    answers["command/app_info"] = () => ({ name: "Ruru", version: "1.2.3", securityAgent: false });
    answers["command/ruru_status"] = () => ({ ...good, agent: null });
    render(<BrowserApp />);
    await screen.findByText("Up to date");
    const nav = within(screen.getByRole("navigation", { name: "Ruru" }));
    expect(nav.getAllByRole("link").map((link) => link.textContent)).toEqual(["Home", "Wall", "Settings"]);
    fireEvent.click(nav.getByRole("link", { name: "Settings" }));
    await heading("Settings");
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByText("Up to date")).toBeInTheDocument();
    expect(calls.filter((path) => path === "command/check_update")).toHaveLength(1);
    expect(calls).not.toContain("command/security_incidents");
  });
});
