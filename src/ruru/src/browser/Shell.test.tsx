import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentDetail } from "../app/api";
import { resetBridge } from "../app/bridge";
import { incidentDetail } from "../test/incidents";
import { UNDO_MS } from "./answers";
import BrowserApp, { RENEW_MS } from "./BrowserApp";
import { startLayout } from "./layout";
import { LIVE_MS } from "./useLive";


const now = Math.floor(Date.now() / 1000);
const picture = (at: number, camera = "gate") => ({ token: `${camera}-${at}`, camera, at });
const gate = incidentDetail({ id: "a1", title: "Person at the gate", threat: "medium", started: now - 600, ended: now - 500, picture: `gate-${now - 590}`, pictures: [picture(now - 600), picture(now - 590), picture(now - 580, "yard")], moments: [picture(now - 600), picture(now - 590), picture(now - 580, "yard")], cameras: ["gate", "yard"] });
const cat = incidentDetail({ id: "b2", title: "Cat on the wall", started: now - 90_000, ended: now - 89_000, pictures: [picture(now - 90_000)], moments: [picture(now - 90_000)] });
const alarm = incidentDetail({ id: "c3", title: "Someone outside", threat: null, started: now - 20, ended: null, startedBy: { kind: "alarm", camera: null, mode: "away", sensors: [{ name: "Gate beam", at: now - 20 }] } });

let incidents: IncidentDetail[];
let calls: string[];
let answers: Record<string, (body: never) => unknown>;
let down: boolean;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  incidents = [gate, cat];
  calls = [];
  down = false;
  answers = {
    session: () => ({ name: "Sam", access: "incidents" }),
    "command/security_incidents": () => incidents,
    "command/security_incident": ({ id }: { id: string }) => incidents.find((one) => one.id === id),
    "command/respond_to_incident": ({ id, response }: { id: string; response: "dismissed" }) => {
      incidents = incidents.map((one) => (one.id === id ? { ...one, response } : one));
      return incidents.find((one) => one.id === id);
    },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    calls.push(path);
    if (down) return new Response("", { status: 502 });
    const result = answers[path]?.(JSON.parse(init.body as string) as never);
    return result === undefined ? new Response(`No answer for ${path}`, { status: 422 }) : new Response(JSON.stringify(result));
  });
  window.history.replaceState(null, "", "/incidents");
});
afterEach(() => {
  resetBridge();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const nav = () => within(screen.getByRole("navigation", { name: "Ruru" }));
const path = () => window.location.pathname;
const title = async (name: string) => {
  await screen.findByRole("heading", { level: 1, name });
  await pass(200);
};
const pass = (time: number) => act(() => vi.advanceTimersByTimeAsync(time));
const key = (name: string) => fireEvent.keyDown(document.body, { key: name });
const asked = (name: string) => calls.filter((call) => call === name).length;

describe("the incidents, as one place", () => {
  it("opens the newest, moves along it, and asks for no session on the way", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    const length = window.history.length;
    key("ArrowRight");
    expect(screen.getByRole("button", { name: "Yard", pressed: true })).toBeInTheDocument();
    key("ArrowLeft");
    key("ArrowLeft");
    key("ArrowLeft");
    await title("Cat on the wall");
    await pass(1000);
    expect(path()).toBe("/incidents/b2");
    expect(window.history.length).toBe(length);
    expect(asked("session")).toBe(1);
    expect(document.title).toBe("Cat on the wall · Ruru");
  });

  it("plays by itself, and stops when told", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    fireEvent.click(await screen.findByRole("button", { name: "Play" }));
    await pass(1000);
    expect(screen.getByRole("button", { name: "Yard", pressed: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("renews the session only when it is used again after an hour", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    vi.setSystemTime(Date.now() + RENEW_MS + 1000);
    await pass(10);
    expect(asked("session")).toBe(1);
    fireEvent(document, new Event("visibilitychange"));
    await pass(10);
    expect(asked("session")).toBe(2);
    expect(screen.getByRole("heading", { level: 1, name: "Person at the gate" })).toBeInTheDocument();
  });

  it("opens the report over it, and closes it to the same incident", async () => {
    incidents = [{ ...gate, report: { finished: true, threat: "medium", confidence: null, summary: [{ text: "They waited.", cites: [] }], observations: [], conclusions: [], uncertainties: [], diagram: null, reviewer: "", corrected: "", why: "", model: "" } }];
    render(<BrowserApp />);
    await title("Person at the gate");
    key("d");
    fireEvent.click(await screen.findByRole("button", { name: "Read the report" }));
    expect(path()).toBe("/incidents/a1/report");
    expect(screen.getByRole("region", { name: "Report" })).toHaveTextContent("They waited.");
    fireEvent.click(screen.getByRole("button", { name: "Close the report" }));
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
  });

  it("says that nothing has happened, or what went wrong", async () => {
    incidents = [];
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByText("Nothing has happened yet")).toBeInTheDocument();
    unmount();
    answers["command/security_incidents"] = () => undefined;
    render(<BrowserApp />);
    expect(await screen.findByText("No answer for command/security_incidents")).toBeInTheDocument();
  });
});

describe("Activity over the page", () => {
  it("opens for the incident shown, and a moment picked in it is where the incident opens", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    key("a");
    const sheet = within(await screen.findByRole("dialog", { name: "Activity" }));
    expect(path()).toBe("/activity/a1");
    expect(document.title).toBe("Activity · Ruru");
    fireEvent.click(sheet.getByRole("button", { name: /^Yard \d/ }));
    fireEvent.click(sheet.getByRole("button", { name: /^Open the incident at Yard/ }));
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    expect(screen.getByRole("button", { name: "Yard", pressed: true })).toBeInTheDocument();
  });

  it("shows a day by its address, and closes to the incidents", async () => {
    window.history.replaceState(null, "", "/activity/day");
    render(<BrowserApp />);
    const sheet = within(await screen.findByRole("dialog", { name: "Activity" }));
    expect(await sheet.findByRole("heading", { name: "Today" })).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "Close Activity" }));
    await waitFor(() => expect(path()).toMatch(/^\/incidents/));
  });
});

describe("the shell", () => {
  it("counts what is to be checked, and marks an alarm that goes on", async () => {
    incidents = [alarm, gate, cat];
    window.history.replaceState(null, "", "/incidents/a1");
    render(<BrowserApp />);
    const bar = await screen.findByRole("link", { name: /Alarm: Gate beam.*Open/ });
    expect(nav().getByRole("link", { name: /^Incidents/ })).toHaveTextContent("2 to check");
    expect(screen.getByRole("navigation", { name: "Ruru" })).toHaveClass("is-alarmed");
    fireEvent.click(bar);
    await title("Someone outside");
    expect(screen.queryByRole("link", { name: /Alarm: Gate beam/ })).not.toBeInTheDocument();
  });

  it("names the alarm first when more goes on", async () => {
    incidents = [{ ...cat, ended: null }, alarm, gate];
    window.history.replaceState(null, "", `/incidents/${gate.id}`);
    render(<BrowserApp />);
    await title("Person at the gate");
    expect(document.querySelector(".live-bar")).toHaveTextContent("Gate beam");
  });

  it("says that an incident is no longer there, and shows no other in its place", async () => {
    window.history.replaceState(null, "", "/incidents/d4");
    render(<BrowserApp />);
    await pass(1000);
    expect(screen.getByText("No answer for command/security_incident")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All fine" })).not.toBeInTheDocument();
  });

  it("says when Ruru can't be reached, and saves no answer then", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    down = true;
    await pass(LIVE_MS * 5);
    expect(screen.getByText(/^Can’t reach Ruru. Last updated/)).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute("data-offline");
    fireEvent.click(screen.getByRole("button", { name: "All fine" }));
    expect(screen.getByText("Can’t reach Ruru, so nothing was saved.", { selector: ".message *" })).toBeInTheDocument();
    down = false;
    await pass(LIVE_MS * 5);
    expect(document.documentElement).not.toHaveAttribute("data-offline");
    expect(asked("command/respond_to_incident")).toBe(0);
  });

  it("offers Undo only while the incident it is about is shown", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    fireEvent.click(screen.getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    key("ArrowLeft");
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    key("ArrowLeft");
    await title("Cat on the wall");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("saves an answer after the time to undo it, also a changed one", async () => {
    render(<BrowserApp />);
    await title("Person at the gate");
    const fine = () => screen.getByRole("button", { name: "All fine" });
    fireEvent.click(fine());
    expect(fine()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(fine()).toHaveAttribute("aria-pressed", "false");
    await pass(1000);
    fireEvent.click(fine());
    await pass(UNDO_MS + LIVE_MS);
    expect(asked("command/respond_to_incident")).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Real concern" }));
    expect(screen.getByRole("button", { name: "Real concern" })).toHaveAttribute("aria-pressed", "true");
    expect(fine()).toHaveAttribute("aria-pressed", "false");
    answers["command/respond_to_incident"] = () => undefined;
    await pass(UNDO_MS + 100);
    expect(screen.getByText("Not saved: Person at the gate", { selector: ".offline *" })).toBeInTheDocument();
    await pass(UNDO_MS * 3);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("gives an alert link its one incident, and says how long it works", async () => {
    answers.session = () => ({ name: "Sam", access: "incident" });
    window.history.replaceState(null, "", "/activity/a1");
    render(<BrowserApp />);
    await title("Person at the gate");
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    expect(document.querySelector(".link-bar")).toHaveTextContent(/One incidentLink works until \w+ \d\d:\d\d$/);
    expect(screen.queryByRole("navigation", { name: "Ruru" })).not.toBeInTheDocument();
    key("a");
    expect(path()).toBe("/incidents/a1");
    expect(asked("command/security_incidents")).toBe(0);
  });

  it("only enables pull-up Activity gesture when the rail sits at the bottom", async () => {
    const innerWidth = window.innerWidth;
    const innerHeight = window.innerHeight;
    let stop: (() => void) | null = null;
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
      stop = startLayout();
      render(<BrowserApp />);
      await title("Person at the gate");
      await waitFor(() => expect(path()).toBe("/incidents/a1"));
      const rail = screen.getByRole("navigation", { name: "Ruru" });
      expect(rail).not.toHaveClass("can-pull");
      fireEvent.pointerDown(rail, { button: 0, pointerId: 1, clientX: 20, clientY: 200 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 40 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 40 });
      expect(path()).toBe("/incidents/a1");

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
      act(() => void window.dispatchEvent(new Event("resize")));
      expect(rail).toHaveClass("can-pull");
      fireEvent.pointerDown(rail, { button: 0, pointerId: 2, clientX: 120, clientY: 780 });
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 120, clientY: 600 });
      fireEvent.pointerUp(window, { pointerId: 2, clientX: 120, clientY: 600 });
      await waitFor(() => expect(path()).toBe("/activity/a1"));
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
      act(() => void window.dispatchEvent(new Event("resize")));
      stop?.();
    }
  });
});
