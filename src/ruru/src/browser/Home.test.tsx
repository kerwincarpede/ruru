import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentItem, type RuruStatus } from "../app/api";
import { resetBridge } from "../app/bridge";
import { RELEASE_MS, STATUS_MS } from "./Home";
import { CAMERAS_RETRY_MS } from "./useAdmin";
import { APART_MS, UNDO_MS } from "./answers";
import BrowserApp from "./BrowserApp";
import { LIVE_MS } from "./useLive";

const settings = { frigateUrl: "http://f", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const gate: IncidentItem = { id: "1000-ab", title: "Person at the gate", started, ended: started + 300, recent: false, cameras: ["front_gate"], threat: "high", picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [] };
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
  window.localStorage.clear();
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const status = () => within(screen.getByRole("list", { name: "Status" }));

describe("Home", () => {
  it("says that everything is well", async () => {
    render(<BrowserApp />);
    expect(await heading("All quiet")).toBeInTheDocument();
    expect(screen.getByText("Nothing needs you. 2 incidents in the last 24 hours, all answered.")).toBeInTheDocument();
    expect(screen.getByText("2 cameras on the wall")).toBeInTheDocument();
    expect(await status().findByText("Up to date")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Unanswered incident" })).not.toBeInTheDocument();
    expect(document.title).toBe("Home · Ruru");
    expect(within(screen.getByRole("navigation", { name: "Ruru" })).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  });

  it("leads with the most serious one, then what else waits, then the rest", async () => {
    const report = { ...gate, id: "r", title: "The last hour", recent: true };
    const van: IncidentItem = { ...gate, id: "van", title: "Van outside", threat: null };
    answers["command/security_incidents"] = () => [report, answered("a"), van, gate];
    render(<BrowserApp />);
    expect(await heading("2 things need you")).toBeInTheDocument();
    const now = within(screen.getByRole("region", { name: "Unanswered incident" }));
    expect(now.getByRole("heading", { level: 2, name: "Person at the gate" })).toBeInTheDocument();
    expect(now.getByText("High threat")).toBeInTheDocument();
    expect(now.getByRole("link", { name: "See what happened" })).toHaveAttribute("href", "/incidents/1000-ab");
    expect(within(screen.getByRole("list", { name: "Also waiting for you" })).getAllByRole("listitem")).toHaveLength(1);
    expect(within(screen.getByRole("list", { name: "Earlier" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("answers one after the other in place, and ends calm", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const van: IncidentItem = { ...gate, id: "van", title: "Van outside", threat: "medium" };
    const cats = ["x", "y"].map((id) => ({ ...answered(id), response: null }));
    answers["command/security_incidents"] = () => [van, gate, ...cats];
    answers["command/respond_to_incident"] = () => gate;
    render(<BrowserApp />);
    await heading("2 things need you");
    const hero = () => within(screen.getByRole("region", { name: "Unanswered incident" }));
    fireEvent.click(hero().getByRole("button", { name: "Real concern" }));
    expect(hero().getByRole("heading", { name: "Van outside" })).toHaveFocus();
    fireEvent.click(hero().getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("heading", { level: 1, name: "1 thing needs you" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    fireEvent.click(hero().getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("heading", { level: 1, name: "All quiet" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Undo All fine: Van outside" }));
    expect(screen.getByRole("heading", { level: 1, name: "1 thing needs you" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    fireEvent.click(hero().getByRole("button", { name: "All fine" }));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    fireEvent.click(screen.getByRole("button", { name: "Review and clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark 2 all fine" }));
    expect(screen.getByText(/^Nothing needs you/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Harmless incidents" })).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  });

  it("says when an answer given here was not saved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers["command/security_incidents"] = () => [gate];
    render(<BrowserApp />);
    await heading("1 thing needs you");
    fireEvent.click(screen.getByRole("button", { name: "All fine" }));
    await act(() => vi.advanceTimersByTimeAsync(APART_MS));
    fireEvent.click(screen.getByRole("button", { name: "Yes, all fine" }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(screen.getByRole("alert")).toHaveTextContent("Your answer was not saved: Person at the gate");
    expect(screen.getByRole("heading", { level: 1, name: "1 thing needs you" })).toBeInTheDocument();
    answers["command/respond_to_incident"] = () => gate;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps an answered incident in sight until it is over", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const cat: IncidentItem = { ...gate, id: "now", title: "Cat on the wall", threat: "low", ended: null };
    answers["command/security_incidents"] = () => [cat, answered("a")];
    render(<BrowserApp />);
    await heading("Something is happening now");
    expect(screen.queryByRole("list", { name: "Still going on" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("heading", { level: 1, name: "Something is still going on" })).toHaveFocus();
    const live = within(screen.getByRole("list", { name: "Still going on" })).getByRole("link");
    expect(live).toHaveAttribute("href", "/incidents/now");
    for (const part of ["Cat on the wall", "Now", "Low threat", "All fine"]) expect(live).toHaveTextContent(part);
    expect(within(screen.getByRole("list", { name: "Earlier" })).getAllByRole("listitem")).toHaveLength(1);
    answers["command/security_incidents"] = () => [{ ...cat, ended: started + 500, response: "dismissed" }, answered("a")];
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(screen.getByRole("heading", { level: 1, name: "All quiet" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Still going on" })).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
  });

  it("asks once before a high threat is marked as fine", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers["command/security_incidents"] = () => [gate];
    render(<BrowserApp />);
    await heading("1 thing needs you");
    fireEvent.click(screen.getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("group", { name: "Mark a high threat as fine? Person at the gate" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Real concern" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "1 thing needs you" })).toBeInTheDocument();
  });

  it("does not call it quiet while the security agent is off", async () => {
    answers["command/ruru_status"] = () => ({ ...good, agent: { ...good.agent, enabled: false } });
    render(<BrowserApp />);
    expect(await heading("Nobody is watching")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Security agent settings" })).toHaveAttribute("href", "/settings/security-agent");
  });

  it("puts what goes on now first, with what Ruru is doing", async () => {
    answers["command/security_incidents"] = () => [gate, { ...gate, id: "now", title: "Van outside", ended: null, threat: null, doing: { what: "pictures", since: started, pictures: 0 } }];
    render(<BrowserApp />);
    const now = await screen.findByRole("region", { name: "Unanswered incident" });
    for (const part of ["Van outside", "Not assessed yet", "Happening now", "Getting pictures", "Getting the first picture…"]) expect(now).toHaveTextContent(part);
    expect(screen.getByRole("link", { name: /^Incidents/ })).toHaveTextContent("2 to check");
  });

  it("shows the last 24 hours, and has nothing to show without incidents", async () => {
    answers["command/security_incidents"] = () => [];
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByText(/^There have been no incidents yet/)).toBeInTheDocument();
    unmount();
    answers["command/security_incidents"] = () => [answered("a"), { ...answered("old"), started: started - 200_000, ended: started - 199_000 }];
    render(<BrowserApp />);
    const day = within(await screen.findByRole("region", { name: "Last 24 hours" }));
    expect(day.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/incidents/a"]);
  });

  it("lights an incident everywhere when it is pointed at", async () => {
    render(<BrowserApp />);
    const row = within(await screen.findByRole("list", { name: "Earlier" })).getAllByRole("link")[0];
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
    expect(await screen.findAllByText("2.0.0 is ready to install")).toHaveLength(2);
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
    await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByText("Up to date")).toBeInTheDocument();
    expect(calls.filter((path) => path === "command/check_update")).toHaveLength(1);
    expect(calls).not.toContain("command/security_incidents");
  });
});
