import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentDetail, type IncidentItem } from "../app/api";
import { resetBridge } from "../app/bridge";
import BrowserApp from "./BrowserApp";
import { dayName } from "../app/times";
import { LIVE_MS } from "./useLive";

const settings = { frigateUrl: null, fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const tokens = ["a", "b", "c"].map((letter) => letter.repeat(32));

const gate: IncidentItem = { id: "1000-ab", title: "Person climbed the gate", started, ended: started + 300, recent: false, cameras: ["front_gate", "driveway"], threat: "high", picture: tokens[1], summary: "Someone climbed over.", response: null, doing: null };
const cat: IncidentItem = { ...gate, id: "900-ab", title: "Cat on the wall", started: started - 90_000, ended: started - 89_000, cameras: ["yard"], threat: "none", picture: null, summary: "", response: "dismissed" };
const detail: IncidentDetail = {
  ...gate,
  pictures: [
    { token: tokens[0], camera: "front_gate", at: started },
    { token: tokens[1], camera: "front_gate", at: started + 60 },
    { token: tokens[2], camera: "driveway", at: started + 120 },
  ],
  events: [
    { at: started, until: null, camera: "", what: "Request: Gate beam" },
    { at: started + 100, until: started + 130, camera: "driveway", what: "Alert: Person" },
    { at: started + 5, until: started + 70, camera: "front_gate", what: "Alert: Person" },
  ],
  assessments: [
    { at: started + 10, threat: null, confidence: null, seen: "", why: "The AI did not answer.", model: "Ollama", pictures: [] },
    { at: started + 70, threat: "high", confidence: "medium", title: "Person climbed the gate", seen: "They climb over.", why: "It looks like a break-in.", model: "Ollama", pictures: [tokens[1]] },
  ],
  responses: [],
  report: {
    finished: true,
    threat: "high",
    confidence: "medium",
    summary: [{ text: "Someone climbed over the gate.", cites: [{ picture: tokens[0] }, { event: 1 }] }],
    observations: [{ text: "A person pulls at the gate.", cites: [{ picture: tokens[2] }, { picture: "gone" }] }],
    conclusions: [{ text: "It looks like a break-in.", cites: [{ picture: tokens[1] }] }],
    uncertainties: ["Whether they left."],
    diagram: null,
    reviewer: "",
    corrected: "",
    why: "",
    model: "Ollama",
  },
};

class Failure {
  constructor(readonly status: number, readonly text: string) {}
}
let answers: Record<string, (body: never) => unknown>;

beforeEach(() => {
  window.history.replaceState(null, "", "/incidents");
  answers = {
    session: () => ({ name: "Alex", access: "admin" }),
    "sign-in": () => null,
    "command/get_settings": () => settings,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: true }),
    "command/security_incidents": () => [gate, cat],
    "command/security_incident": () => detail,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    const body = JSON.parse(init.body as string) as never;
    const result = answers[path] ? await answers[path](body) : new Failure(404, `No answer for ${path}`);
    return result instanceof Failure ? new Response(result.text, { status: result.status }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const rows = () => screen.getAllByRole("list", { name: /^Incidents, / }).flatMap((list) => within(list).getAllByRole("link"));
const listed = async () => {
  await screen.findAllByRole("list", { name: /^Incidents, / });
  return rows().map((link) => link.querySelector(".item-about b")?.textContent);
};

describe("the list of incidents", () => {
  it("shows them as the server orders them, each with a link", async () => {
    render(<BrowserApp />);
    expect(await listed()).toEqual(["Person climbed the gate", "Cat on the wall"]);
    const [first, second] = rows();
    expect(first).toHaveAttribute("href", "/incidents/1000-ab");
    expect(first).toHaveTextContent("Front gate, Driveway");
    expect(first).toHaveTextContent("High threat");
    expect(first.querySelector("img")).toHaveAttribute("src", `/files/1000-ab/${tokens[1]}.jpg`);
    expect(second).toHaveTextContent("No threatDismissed");
    expect(document.title).toBe("Incidents · Ruru");
    expect(screen.getByRole("link", { name: "Incidents 1 without an answer" })).toHaveAttribute("aria-current", "true");
  });

  it("searches and filters, and keeps that while one is open", async () => {
    render(<BrowserApp />);
    await listed();
    fireEvent.change(screen.getByLabelText("Search incidents"), { target: { value: "cat" } });
    expect(await listed()).toEqual(["Cat on the wall"]);
    press("High");
    fireEvent.click(await screen.findByRole("button", { name: "Show all" }));
    expect(await listed()).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Camera"), { target: { value: "driveway" } });
    expect(await listed()).toEqual(["Person climbed the gate"]);
    fireEvent.click(rows()[0]);
    await screen.findByRole("heading", { level: 1, name: detail.title });
    fireEvent.click(screen.getByRole("link", { name: "Incidents", current: false }));
    expect(await listed()).toEqual(["Person climbed the gate"]);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2001-01-01" } });
    expect(screen.getByText("No incidents match.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "" } });
    press("All");
    expect(await listed()).toHaveLength(1);
  });

  it("filters by day on the week, and by what has no answer", async () => {
    render(<BrowserApp />);
    await listed();
    const day = screen.getByRole("button", { name: new RegExp(`^${dayName(cat.started)}, 1 incident`) });
    fireEvent.click(day);
    expect(day).toHaveAttribute("aria-pressed", "true");
    expect(await listed()).toEqual(["Cat on the wall"]);
    fireEvent.click(day);
    fireEvent.click(screen.getByRole("button", { name: "No answer yet 1" }));
    expect(await listed()).toEqual(["Person climbed the gate"]);
    expect(document.querySelectorAll(".mark.is-out")).toHaveLength(1);
  });

  it("goes back a week at a time as far as there are incidents", async () => {
    answers["command/security_incidents"] = () => [gate, { ...cat, started: cat.started - 8 * 86_400, ended: null }];
    render(<BrowserApp />);
    await listed();
    expect(screen.getByRole("button", { name: "Later week" })).toBeDisabled();
    while (!screen.getByRole<HTMLButtonElement>("button", { name: "Earlier week" }).disabled) press("Earlier week");
    expect(screen.getByRole("region", { name: "Days" }).querySelector(".mark.is-none")).toBeInTheDocument();
  });

  it("says when there are none, or no security agent", async () => {
    answers["command/security_incidents"] = () => [];
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByText(/^Nothing has happened yet/)).toBeInTheDocument();
    unmount();
    answers["command/app_info"] = () => ({ name: "Ruru", version: "1.2.3", securityAgent: false });
    render(<BrowserApp />);
    expect(await screen.findByText(/needs Ruru’s Ubuntu .deb/)).toBeInTheDocument();
  });

  it("follows along, and keeps the last list when Ruru can't be reached", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<BrowserApp />);
    expect(await listed()).toHaveLength(2);
    answers["command/security_incidents"] = () => [{ ...gate, id: "2000-ab", title: "Van outside", ended: null }, gate, cat];
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(await listed()).toHaveLength(3);
    expect(screen.getByText("Happening now")).toBeInTheDocument();
    answers["command/security_incidents"] = () => new Failure(502, "");
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(screen.getByRole("alert")).toHaveTextContent("Ruru can’t be reached.");
    expect(await listed()).toHaveLength(3);
  });
});
