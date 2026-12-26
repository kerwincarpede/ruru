import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentDetail, type IncidentItem, type RuruStatus } from "../../app/api";
import { resetBridge } from "../../app/bridge";
import { incidentDetail } from "../../test/incidents";
import { APART_MS, UNDO_MS } from "../answers";
import BrowserApp from "../BrowserApp";
import { CAMERAS_RETRY_MS } from "../useAdmin";
import { LIVE_MS } from "../useLive";
import { forgetStatus, RELEASE_MS, STATUS_MS } from "./useStatus";

const settings = { frigateUrl: "http://f", fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const nobody = { kind: "camera" as const, camera: null, mode: null, sensors: [] };
const gate = incidentDetail({ id: "1000-ab", title: "Person at the gate", started, ended: started + 300, cameras: ["front_gate"], threat: "high", picture: null, startedBy: nobody });
const van = { ...gate, id: "van", title: "Van outside", threat: "medium" as const };
const cat = (id: string, more: Partial<IncidentItem> = {}): IncidentDetail => ({ ...gate, id, title: `Cat ${id}`, threat: "none", response: "dismissed", ...more });
const good: RuruStatus = {
  version: "1.2.3",
  up: 50_400,
  wall: { reported: true, cameras: 2, shown: true, streams: true, problems: [], recovered: [] },
  homeAssistant: true,
  agent: { enabled: true, running: true, connected: true, analysis: true, message: null },
  house: null,
};

let answers: Record<string, (body: never) => unknown>;
let calls: string[];
let incidents: IncidentDetail[];
let down: boolean;

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  calls = [];
  down = false;
  incidents = [cat("a"), cat("b")];
  answers = {
    session: () => ({ name: "Alex", access: "admin" }),
    "command/get_settings": () => settings,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: true }),
    "command/frigate_cameras": () => [],
    "command/security_incidents": () => incidents,
    "command/security_incident": ({ id }: { id: string }) => incidents.find((one) => one.id === id),
    "command/respond_to_incident": ({ id, response }: { id: string; response: "dismissed" }) => {
      incidents = incidents.map((one) => (one.id === id ? { ...one, response } : one));
      return incidents.find((one) => one.id === id);
    },
    "command/ruru_status": () => good,
    "command/fake_update": () => null,
    "command/check_update": () => null,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    calls.push(path);
    if (down) return new Response("", { status: 502 });
    const result = answers[path]?.(JSON.parse(init.body as string) as never);
    return result === undefined ? new Response(`No answer for ${path}`, { status: 422 }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  forgetStatus();
  window.localStorage.clear();
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const now = (name: string) => screen.getByRole("heading", { level: 1, name });
const lead = () => within(document.querySelector<HTMLElement>(".home-focus")!);
const lately = () => within(screen.getByRole("region", { name: "Lately" }));
const status = () => within(screen.getByRole("region", { name: "Status" }));
const problems = () => within(screen.getByRole("list", { name: "Problems" }));
const pass = (time: number) => act(() => vi.advanceTimersByTimeAsync(time));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const said = (text: string) => screen.getByText(text, { selector: ".message *" });

describe("Home at rest", () => {
  it("says that all is quiet, with the state of the house and the newest incident", async () => {
    render(<BrowserApp />);
    expect(await heading("All quiet")).toBeInTheDocument();
    expect(screen.getByText(/^Nothing new since/)).toBeInTheDocument();
    expect(await status().findByText("Up to date")).toBeInTheDocument();
    expect(status().getAllByRole("link").map((link) => link.textContent)).toEqual(["All playing2 cameras", "WatchingSecurity agent", "Up to dateRuru 1.2.3"]);
    expect(lead().getByRole("heading", { level: 2, name: "Cat a" })).toBeInTheDocument();
    expect(lead().getByRole("link", { name: "Look back" })).toHaveAttribute("href", "/incidents/a");
    expect(lead().queryByRole("button")).not.toBeInTheDocument();
    expect(lately().getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/incidents/all", "/incidents/b"]);
    expect(document.querySelector(".home-today a")).toHaveAttribute("href", "/activity/day");
    expect(screen.queryByRole("list", { name: "Problems" })).not.toBeInTheDocument();
    expect(document.title).toBe("Home · Ruru");
  });

  it("leads with the most serious one, and counts what is to be checked", async () => {
    const report = { ...gate, id: "r", title: "The last hour", recent: true };
    incidents = [report, cat("a"), van, gate];
    render(<BrowserApp />);
    expect(await heading("2 to check")).toBeInTheDocument();
    expect(lead().getByRole("heading", { level: 2, name: "Person at the gate" })).toBeInTheDocument();
    expect(lead().getByText(/^High/)).toBeInTheDocument();
    expect(lead().getByRole("link", { name: "Look at it" })).toHaveAttribute("href", "/incidents/1000-ab");
    expect(lately().getByRole("listitem")).toHaveTextContent("The last hour");
  });

  it("names the sensors that set off the alarm, and says what the AI is doing", async () => {
    const rung = { at: started, mode: "away" as const, sensors: [{ name: "Gate beam", at: started }] };
    incidents = [{ ...gate, startedBy: { kind: "alarm", camera: null, ...rung }, alarms: [rung], doing: { what: "writing", since: started, pictures: 0 } }];
    render(<BrowserApp />);
    await heading("One to check");
    expect(lead().getByText(/Gate beam/)).toBeInTheDocument();
    expect(lead().getByText("Writing the report")).toBeInTheDocument();
  });

  it("has little to show without incidents", async () => {
    incidents = [];
    render(<BrowserApp />);
    expect(await heading("All quiet")).toBeInTheDocument();
    expect(screen.getByText("No incidents yet")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Lately" })).not.toBeInTheDocument();
  });
});

describe("answering on Home", () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));

  it("takes one after the other in place, and ends calm", async () => {
    incidents = [van, gate, cat("x", { response: null }), cat("y", { response: null })];
    render(<BrowserApp />);
    await heading("2 to check");
    fireEvent.click(lead().getByRole("button", { name: "Real concern" }));
    expect(lead().getByRole("heading", { name: "Van outside" })).toHaveFocus();
    fireEvent.click(lead().getByRole("button", { name: "All fine" }));
    expect(now("One to check")).toBeInTheDocument();
    await pass(1000);
    fireEvent.click(lead().getByRole("button", { name: "All fine" }));
    expect(now("All quiet")).toHaveFocus();
    expect(said("Marked all fine")).toBeInTheDocument();
    press("Undo");
    expect(now("One to check")).toBeInTheDocument();
    await pass(1000);
    fireEvent.click(lead().getByRole("button", { name: "All fine" }));
    await pass(UNDO_MS + LIVE_MS);
    expect(incidents.map(({ response }) => response)).toEqual(["dismissed", "confirmed", null, null]);
  });

  it("clears the harmless ones after showing them, with one Undo", async () => {
    incidents = [cat("x", { response: null }), cat("y", { response: null, threat: "low" })];
    render(<BrowserApp />);
    await heading("All quiet");
    expect(document.querySelector(".clear")).toHaveTextContent("2 can wait");
    press("Clear");
    const question = within(screen.getByRole("dialog", { name: "2 can wait" }));
    expect(question.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(question.getByRole("button", { name: "Mark all 2 fine" }));
    expect(now("All quiet")).toHaveFocus();
    expect(document.querySelector(".clear")).toBeNull();
    press("Undo");
    expect(document.querySelector(".clear")).toHaveTextContent("2 can wait");
    await pass(UNDO_MS + 100);
    expect(calls).not.toContain("command/respond_to_incident");
  });

  it("says when an answer was not saved", async () => {
    incidents = [van];
    const respond = answers["command/respond_to_incident"];
    delete answers["command/respond_to_incident"];
    render(<BrowserApp />);
    await heading("One to check");
    fireEvent.click(lead().getByRole("button", { name: "All fine" }));
    await pass(UNDO_MS + 100);
    expect(screen.getByText("Not saved: Van outside")).toBeInTheDocument();
    expect(now("One to check")).toBeInTheDocument();
    answers["command/respond_to_incident"] = respond;
    press("Try again");
    await pass(100);
    expect(now("All quiet")).toBeInTheDocument();
  });

  it("asks once before a high threat is marked as fine", async () => {
    incidents = [gate];
    render(<BrowserApp />);
    await heading("One to check");
    fireEvent.click(lead().getByRole("button", { name: "All fine" }));
    const question = within(screen.getByRole("dialog", { name: "Mark a high threat as fine?" }));
    expect(question.getByText("Person at the gate")).toBeInTheDocument();
    fireEvent.click(question.getByRole("button", { name: "Cancel" }));
    expect(now("One to check")).toBeInTheDocument();
    fireEvent.click(lead().getByRole("button", { name: "All fine" }));
    await pass(APART_MS);
    press("Yes, all fine");
    expect(now("All quiet")).toBeInTheDocument();
  });

  it("keeps the incident that is shown while a hand is near it", async () => {
    incidents = [van];
    render(<BrowserApp />);
    await heading("One to check");
    fireEvent.pointerMove(document.querySelector(".home-focus")!, { pointerType: "mouse" });
    incidents = [gate, van];
    await pass(LIVE_MS + 100);
    expect(now("2 to check")).toBeInTheDocument();
    expect(lead().getByRole("heading", { name: "Van outside" })).toBeInTheDocument();
  });
});

describe("while something is going on", () => {
  const rung = { at: started, mode: "away" as const, sensors: [{ name: "Gate beam", at: started }, { name: "Yard door", at: started + 5 }] };
  const alarm = (more: Partial<IncidentDetail> = {}): IncidentDetail => ({ ...gate, id: "c3", title: "Someone outside", threat: null, ended: null, startedBy: { kind: "alarm", camera: null, ...rung }, alarms: [rung], ...more });

  it("puts the alarm over all of Home, with its sensors and every picture so far", async () => {
    const pictures = [0, 60, 120].map((after) => ({ token: `t${after}`, camera: after === 120 ? "yard" : "front_gate", at: started + after }));
    incidents = [alarm({ pictures, moments: pictures, picture: "t0", doing: { what: "checking", since: started, pictures: 3 }, events: [{ at: started + 60, until: null, camera: "front_gate", what: "Person" }] }), gate];
    render(<BrowserApp />);
    expect(await heading("Gate beam and Yard door")).toBeInTheDocument();
    expect(screen.getByText("The alarm went off")).toBeInTheDocument();
    expect(screen.getByText("Someone outside")).toBeInTheDocument();
    expect(screen.getByText("10 min ago")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Lately" })).not.toBeInTheDocument();
    const strip = within(await screen.findByRole("list", { name: "Earlier pictures" }));
    expect(strip.getAllByRole("button")).toHaveLength(2);
    expect(document.querySelector(".alarm-picture img")).toHaveAttribute("src", "/files/c3/t120.jpg");
    expect(within(screen.getByRole("list", { name: "What happened" })).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/incidents/c3");
    fireEvent.click(strip.getAllByRole("button")[0]);
    expect(window.location.pathname).toBe("/incidents/c3");
  });

  it.each([[null], [[]]])("says that the alarm went off when its sensors are %j", async (sensors) => {
    incidents = [alarm({ startedBy: { kind: "alarm", camera: null, mode: "away", sensors }, alarms: [{ at: started, mode: "away", sensors }] })];
    render(<BrowserApp />);
    expect(await screen.findByText("The alarm went off")).toBeInTheDocument();
    expect(screen.getByText("No picture yet")).toBeInTheDocument();
    expect(document.querySelector(".alarm-what")).not.toHaveTextContent("beam");
  });

  it("shows one a camera began without calling it an alarm, and what else goes on", async () => {
    incidents = [alarm({ id: "d4", startedBy: nobody, alarms: [], doing: { what: "pictures", since: started, pictures: 0 } }), alarm({ id: "e5", title: "Van outside", startedBy: nobody, alarms: [] })];
    render(<BrowserApp />);
    expect(await heading("Front gate")).toBeInTheDocument();
    expect(screen.getByText("Happening now")).toBeInTheDocument();
    expect(screen.getByText("Getting the first picture")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Also happening now" })).getByRole("link")).toHaveAttribute("href", "/incidents/e5");
  });

  it("stays after an answer until it is over", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    incidents = [alarm()];
    render(<BrowserApp />);
    await heading("Gate beam and Yard door");
    press("Real concern");
    expect(screen.getByRole("button", { name: "Real concern" })).toHaveAttribute("aria-pressed", "true");
    await pass(UNDO_MS + LIVE_MS);
    expect(now("Gate beam and Yard door")).toBeInTheDocument();
    incidents = [{ ...incidents[0], ended: started + 500 }];
    await pass(LIVE_MS + 100);
    expect(now("All quiet")).toBeInTheDocument();
  });

  it("does not say that it is watched when the security agent has stopped", async () => {
    incidents = [{ ...gate, ended: null, doing: null }];
    answers["command/ruru_status"] = () => ({ ...good, agent: { ...good.agent, running: false, connected: false } });
    render(<BrowserApp />);
    expect(await screen.findByText("Not watching")).toBeInTheDocument();
    expect(screen.queryByText("Watching")).toBeNull();
  });

  it("offers no Undo once the page was hidden, as the answer is sent then", async () => {
    incidents = [gate];
    render(<BrowserApp />);
    await heading("One to check");
    fireEvent.click(lead().getByRole("button", { name: "Real concern" }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    hidden.mockRestore();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(calls).toContain("command/respond_to_incident");
  });

  it("is told in a bar on the other pages", async () => {
    incidents = [alarm({ startedBy: nobody, alarms: [] }), gate];
    window.history.replaceState(null, "", "/incidents/all");
    render(<BrowserApp />);
    expect(await screen.findByRole("link", { name: /^Happening now: Someone outside/ })).toHaveAttribute("href", "/incidents/c3");
  });

  it.each(["/settings/people", "/activity/1000-ab"])("is told over %s, which covers the page", async (address) => {
    incidents = [alarm(), gate];
    window.history.replaceState(null, "", address);
    render(<BrowserApp />);
    const page = await screen.findByRole("dialog");
    expect(await within(page).findByRole("link", { name: /^Alarm: / })).toHaveAttribute("href", "/incidents/c3");
  });

  it("is not told over its own activity", async () => {
    incidents = [alarm(), gate];
    window.history.replaceState(null, "", "/activity/c3");
    render(<BrowserApp />);
    const page = await screen.findByRole("dialog");
    await within(page).findByRole("button", { name: /close/i });
    expect(within(page).queryByRole("link", { name: /^Alarm: / })).toBeNull();
  });
});

describe("what is wrong, on Home", () => {
  it("does not call it quiet while the security agent is off", async () => {
    answers["command/ruru_status"] = () => ({ ...good, agent: { ...good.agent, enabled: false } });
    render(<BrowserApp />);
    expect(await heading("Nobody is watching")).toBeInTheDocument();
    expect(screen.getByText(/^The last one was/)).toBeInTheDocument();
    expect(problems().getByRole("link", { name: "The security agent is off" })).toHaveAttribute("href", "/settings/security-agent");
  });

  it("names each problem, with the way to it", async () => {
    answers["command/ruru_status"] = () => ({ ...good, homeAssistant: false, wall: { ...good.wall, problems: ["garage"] } });
    answers["command/check_update"] = () => "2.0.0";
    render(<BrowserApp />);
    expect(await heading("Ruru needs attention")).toBeInTheDocument();
    expect(problems().getByRole("link", { name: /Home Assistant.*Not connected/ })).toHaveAttribute("href", "/settings/home-assistant");
    expect(problems().getByRole("link", { name: /Garage camera.*Not playing/ })).toHaveAttribute("href", "/wall");
    expect(status().getByRole("link", { name: /1 not playing/ })).toHaveAttribute("href", "/wall");
    expect(await status().findByRole("link", { name: /2.0.0 is ready/ })).toHaveAttribute("href", "/settings/updates");
  });

  it("counts many cameras that do not play", async () => {
    answers["command/ruru_status"] = () => ({ ...good, wall: { ...good.wall, cameras: 6, problems: ["garage", "gate", "yard", "porch", "drive"] } });
    render(<BrowserApp />);
    await heading("Ruru needs attention");
    expect(problems().getByRole("link", { name: "5 cameras Not playing" })).toBeInTheDocument();
  });

  it("never says that all is well when it can't tell", async () => {
    delete answers["command/ruru_status"];
    render(<BrowserApp />);
    expect(await heading("Ruru needs attention")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("No answer for command/ruru_status");
  });

  it("says what went wrong instead of an empty page", async () => {
    delete answers["command/security_incidents"];
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer for command/security_incidents");
  });

  it("keeps what it knew when Ruru can't be reached", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<BrowserApp />);
    await heading("All quiet");
    down = true;
    await pass(STATUS_MS * 4);
    expect(now("Out of reach")).toBeInTheDocument();
    expect(lately().getByRole("link", { name: /Cat b/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps it on the way back from an incident as well", async () => {
    render(<BrowserApp />);
    await heading("All quiet");
    fireEvent.click(lately().getByRole("link", { name: /Cat b/ }));
    await waitFor(() => expect(screen.queryByRole("heading", { level: 1, name: "All quiet" })).toBeNull());
    down = true;
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(await heading("Out of reach")).toBeInTheDocument();
    expect(status().getByText("All playing")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks Frigate again until it answers", async () => {
    vi.useFakeTimers();
    delete answers["command/frigate_cameras"];
    render(<BrowserApp />);
    await pass(10);
    expect(problems().getByRole("link", { name: /Frigate/ })).toBeInTheDocument();
    answers["command/frigate_cameras"] = () => [];
    await pass(CAMERAS_RETRY_MS);
    expect(screen.queryByRole("list", { name: "Problems" })).not.toBeInTheDocument();
  });

  it("remembers its scroll position after loading and restores it on Back", async () => {
    render(<BrowserApp />);
    await heading("All quiet");
    const home = document.querySelector<HTMLElement>(".home")!;
    home.scrollTop = 240;
    fireEvent.scroll(home);
    fireEvent.click(lately().getByRole("link", { name: /Cat b/ }));
    await waitFor(() => expect(document.querySelector(".home")).toBeNull());
    window.history.back();
    await heading("All quiet");
    expect(document.querySelector<HTMLElement>(".home")!.scrollTop).toBe(240);
  });
});

describe("updates, on Home", () => {
  it("keeps up with new releases and with an update while it stays open", async () => {
    vi.useFakeTimers();
    answers["command/check_update"] = () => "2.0.0";
    render(<BrowserApp />);
    await pass(10);
    expect(status().getByText("2.0.0 is ready")).toBeInTheDocument();
    answers["command/check_update"] = () => "2.1.0";
    await pass(RELEASE_MS + 2 * STATUS_MS);
    expect(status().getByText("2.1.0 is ready")).toBeInTheDocument();
    answers["command/check_update"] = () => null;
    answers["command/ruru_status"] = () => ({ ...good, version: "2.1.0" });
    await pass(2 * STATUS_MS);
    expect(status().getByText("Ruru 2.1.0").closest("a")).toHaveTextContent("Up to date");
  });

  it("checks once while the pages change, and leaves out incidents without the agent", async () => {
    answers["command/app_info"] = () => ({ name: "Ruru", version: "1.2.3", securityAgent: false });
    answers["command/ruru_status"] = () => ({ ...good, agent: null });
    render(<BrowserApp />);
    expect(await heading("Ruru is running")).toBeInTheDocument();
    await status().findByText("Up to date");
    expect(status().getByText("Home Assistant")).toBeInTheDocument();
    expect(document.querySelector(".home-today")).toBeNull();
    const nav = within(screen.getByRole("navigation", { name: "Ruru" }));
    fireEvent.click(nav.getByRole("link", { name: "Wall" }));
    fireEvent.click(nav.getByRole("link", { name: "Home" }));
    await heading("Ruru is running");
    expect(await status().findByText("Up to date")).toBeInTheDocument();
    expect(calls.filter((path) => path === "command/check_update")).toHaveLength(1);
    expect(calls).not.toContain("command/security_incidents");
  });
});
