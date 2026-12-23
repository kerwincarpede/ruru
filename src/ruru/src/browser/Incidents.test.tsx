import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentDetail, type IncidentItem } from "../app/api";
import { resetBridge } from "../app/bridge";
import { APART_MS, UNDO_MS } from "./answers";
import BrowserApp from "./BrowserApp";
import { dayName } from "../app/times";
import { LIVE_MS } from "./useLive";

const settings = { frigateUrl: null, fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const tokens = ["a", "b", "c"].map((letter) => letter.repeat(32));

const gate: IncidentItem = { id: "1000-ab", title: "Person climbed the gate", started, ended: started + 300, recent: false, cameras: ["front_gate", "driveway"], threat: "high", picture: tokens[1], summary: "Someone climbed over.", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [] };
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
  window.localStorage.clear();
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const rows = () => screen.getAllByRole("list", { name: /^Incidents, / }).flatMap((list) => within(list).queryAllByRole("link"));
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
    expect(second).toHaveTextContent("No threatAll fine");
    expect(document.title).toBe("Incidents · Ruru");
    expect(screen.getByRole("link", { name: /^Incidents\b.*1 to check$/ })).toHaveAttribute("aria-current", "page");
  });

  it("says in one line what set off the alarm", async () => {
    const alarm = (sensors: { name: string; at: number }[]) => ({ at: started, mode: "away" as const, sensors });
    const beam = alarm([{ name: "Main gate beam", at: started }]);
    answers["command/security_incidents"] = () => [
      { ...gate, startedBy: { kind: "alarm", camera: null, ...beam }, alarms: [beam] },
      { ...cat, startedBy: { kind: "camera", camera: "gate", mode: null, sensors: [] }, alarms: [alarm([])] },
    ];
    render(<BrowserApp />);
    await listed();
    const [first, second] = rows();
    expect(within(first).getByText("Alarm: Main gate beam")).toBeInTheDocument();
    expect(within(second).getByText("Alarm: Sensor not known")).toBeInTheDocument();
  });

  it("searches and filters, and keeps that while one is open", async () => {
    render(<BrowserApp />);
    await listed();
    fireEvent.change(screen.getByLabelText("Search incidents"), { target: { value: "cat" } });
    expect(await listed()).toEqual(["Cat on the wall"]);
    press("High");
    expect(screen.getByText("No incidents match.")).toBeInTheDocument();
    press("Remove filter High");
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
    expect(await listed()).toHaveLength(1);
    press("All");
    expect(await listed()).toHaveLength(2);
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

  it("holds a new incident back while the page is scrolled, until it is asked for", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<BrowserApp />);
    await listed();
    const page = document.querySelector(".today") as Element;
    page.scrollTop = 600;
    fireEvent.scroll(page);
    answers["command/security_incidents"] = () => [{ ...gate, id: "2000-ab", title: "Van outside", ended: null }, gate, cat];
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(await listed()).toHaveLength(2);
    press("New: Van outside");
    expect(await listed()).toEqual(["Van outside", "Person climbed the gate", "Cat on the wall"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });
});

describe("answering from the list", () => {
  let given: { id: string; response: string }[];
  const row = (title: string) => within(screen.getByText(title, { selector: ".item-about b" }).closest("li")!);
  const harmless: IncidentItem = { ...cat, response: null };
  const van: IncidentItem = { ...harmless, id: "800-ab", title: "Van turning round", threat: "low" };

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    given = [];
    const items = [gate, harmless, van];
    answers["command/security_incidents"] = () => items;
    answers["command/respond_to_incident"] = (body: (typeof given)[0]) => {
      given.push(body);
      const at = items.findIndex(({ id }) => id === body.id);
      items[at] = { ...items[at], response: body.response as "dismissed" };
      return items[at];
    };
  });

  it("takes one answer in place, with undo under the keyboard, then saves it", async () => {
    render(<BrowserApp />);
    await listed();
    const fine = row("Cat on the wall").getByRole("button", { name: "All fine" });
    fine.focus();
    fireEvent.click(fine);
    const undo = row("Cat on the wall").getByRole("button", { name: "Undo All fine: Cat on the wall" });
    expect(undo).toHaveFocus();
    expect(screen.getByRole("link", { name: /^Incidents\b.*1 to check$/ })).toBeInTheDocument();
    fireEvent.click(undo);
    expect(row("Cat on the wall").getByRole("button", { name: "All fine" })).toHaveFocus();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
    expect(given).toEqual([]);
    fireEvent.click(row("Person climbed the gate").getByRole("button", { name: "Real concern" }));
    fireEvent.blur(document.activeElement!);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(given).toEqual([{ id: "1000-ab", response: "confirmed" }]);
    expect(row("Person climbed the gate").queryByRole("button")).not.toBeInTheDocument();
    expect(row("Person climbed the gate").getByRole("group")).toHaveTextContent("Real concern");
  });

  it("keeps an answered row where it is under No answer yet, until the filter changes", async () => {
    render(<BrowserApp />);
    await listed();
    press("No answer yet 3");
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "All fine" }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + LIVE_MS));
    expect(await listed()).toHaveLength(3);
    press("All");
    press("No answer yet 2");
    expect(await listed()).toEqual(["Person climbed the gate", "Van turning round"]);
  });

  it("clears the harmless ones together after showing them, and never the serious one", async () => {
    render(<BrowserApp />);
    await listed();
    expect(screen.getByRole("heading", { name: "2 look harmless" })).toBeInTheDocument();
    press("Review");
    const dialog = within(screen.getByRole("dialog", { name: "Were these all fine?" }));
    expect(dialog.getAllByRole("checkbox")).toHaveLength(2);
    expect(dialog.queryByText("Person climbed the gate")).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole("checkbox", { name: /Van turning round/ }));
    expect(dialog.getByRole("button", { name: "Mark 1 all fine" })).toBeEnabled();
    fireEvent.click(dialog.getByRole("checkbox", { name: /Cat on the wall/ }));
    expect(dialog.getByRole("button", { name: "None chosen" })).toBeDisabled();
    for (const box of dialog.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(dialog.getByRole("button", { name: "Mark 2 all fine" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("The harmless ones are answered.")).toBeInTheDocument();
    press("Undo All fine: 2 incidents");
    expect(screen.getByRole("heading", { name: "2 look harmless" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    press("Review");
    press("Mark 2 all fine");
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(given.map(({ id }) => id)).toEqual(["900-ab", "800-ab"]);
  });

  it("saves at once when the page is put away or left", async () => {
    render(<BrowserApp />);
    await listed();
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "All fine" }));
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(10));
    hidden.mockRestore();
    expect(given).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    fireEvent.click(row("Van turning round").getByRole("button", { name: "All fine" }));
    fireEvent.click(screen.getByRole("link", { name: "Home" }));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(given).toHaveLength(2);
  });

  it("undoes the last answer with Ctrl+Z, but not while typing", async () => {
    render(<BrowserApp />);
    await listed();
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "All fine" }));
    fireEvent.keyDown(screen.getByLabelText("Search incidents"), { key: "z", ctrlKey: true });
    expect(row("Cat on the wall").getByRole("button", { name: /^Undo/ })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(row("Cat on the wall").getByRole("button", { name: "All fine" })).toBeInTheDocument();
  });

  it("says so when an answer is not saved, and tries again", async () => {
    const respond = answers["command/respond_to_incident"];
    answers["command/respond_to_incident"] = () => new Failure(422, "No room left.");
    render(<BrowserApp />);
    await listed();
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "All fine" }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(row("Cat on the wall").getByText("Not saved")).toBeInTheDocument();
    answers["command/respond_to_incident"] = respond;
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "Try again" }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(given).toHaveLength(1);
  });

  const swiping = (title: string) => {
    const item = screen.getByText(title).closest("li")!;
    const swipe = (to: number) => {
      const touch = { pointerType: "touch", isPrimary: true, clientY: 100 };
      fireEvent.pointerDown(item, { ...touch, clientX: 100 });
      fireEvent.pointerMove(item, { ...touch, clientX: 100 + to / 2 });
      fireEvent.pointerMove(item, { ...touch, clientX: 100 + to });
      fireEvent.pointerUp(item, { ...touch, clientX: 100 + to });
    };
    const release = () => fireEvent.click(within(item).getByRole("link"));
    return { item, swipe, release };
  };

  it("asks once before a high threat is marked as fine, with Cancel under the keyboard", async () => {
    render(<BrowserApp />);
    await listed();
    const high = row("Person climbed the gate");
    const fine = high.getByRole("button", { name: "All fine" });
    fine.focus();
    fireEvent.click(fine);
    expect(high.getByText("Mark a high threat as fine?")).toBeInTheDocument();
    expect(high.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(high.getByRole("button", { name: "Yes, all fine" }));
    expect(high.getByRole("button", { name: "Yes, all fine" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(high.getByRole("button", { name: "All fine" })).toHaveFocus();
    fireEvent.click(high.getByRole("button", { name: "All fine" }));
    await act(() => vi.advanceTimersByTimeAsync(APART_MS));
    fireEvent.click(high.getByRole("button", { name: "Yes, all fine" }));
    fireEvent.click(high.getByRole("button", { name: "Undo All fine: Person climbed the gate" }));
    expect(high.queryByText("Mark a high threat as fine?")).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(given).toEqual([]);
  });

  it("asks the same after a swipe on a high threat", async () => {
    render(<BrowserApp />);
    await listed();
    const { item, swipe } = swiping("Person climbed the gate");
    swipe(150);
    expect(within(item).getByText("Mark a high threat as fine?")).toBeInTheDocument();
    swipe(150);
    expect(within(item).getByRole("button", { name: "Yes, all fine" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(APART_MS + UNDO_MS));
    expect(given).toEqual([]);
    fireEvent.click(within(item).getByRole("button", { name: "Yes, all fine" }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(given).toEqual([{ id: "1000-ab", response: "dismissed" }]);
  });

  it("takes a swipe to the right as All fine, and a short one as nothing", async () => {
    render(<BrowserApp />);
    await listed();
    const { item, swipe, release } = swiping("Cat on the wall");
    swipe(60);
    release();
    expect(window.location.pathname).toBe("/incidents");
    expect(within(item).getByRole("button", { name: "All fine" })).toBeInTheDocument();
    swipe(150);
    release();
    expect(window.location.pathname).toBe("/incidents");
    expect(within(item).getByRole("button", { name: /^Undo/ })).toBeInTheDocument();
  });

  it("folds harmless ones that were all fine, and opens them", async () => {
    const old = ["x", "y", "z"].map((id, index) => ({ ...cat, id, title: `Cat ${id}`, started: cat.started - 100_000 - index * 60 }));
    answers["command/security_incidents"] = () => [gate, ...old];
    render(<BrowserApp />);
    expect(await listed()).toEqual(["Person climbed the gate"]);
    press(/^3 harmless, all fine/);
    expect(await screen.findByText("Cat y")).toBeInTheDocument();
    press("Filters");
    press("No threat");
    expect(screen.queryByText(/^3 harmless/)).not.toBeInTheDocument();
    expect(await listed()).toHaveLength(3);
  });
});
