import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentDetail } from "../../app/api";
import { resetBridge } from "../../app/bridge";
import { exactClock } from "../../app/times";
import { incidentDetail } from "../../test/incidents";
import BrowserApp from "../BrowserApp";
import { busy, look, picture, report, room, said, seen, START } from "../../test/activity";
import type { Room } from "./room";

let space: Room;
let still: boolean;
let incidents: IncidentDetail[];
let failing: string[];

vi.mock("./useRoom", () => ({ useRoom: () => [{ current: null }, space] }));

const night = busy(3, 2, { id: "a1", title: "People at the gate" });
const quiet = incidentDetail({ id: "b2", title: "Cat on the wall", started: START - 3600, ended: START - 3500, threat: "none", pictures: [picture("camera_1", START - 3590)], events: [seen("camera_1", START - 3595, START - 3580, "Cat")], assessments: [look(START - 3550, "none", `camera_1-${START - 3590}`)] });
const before = incidentDetail({ id: "c3", title: "A van", started: START - 3 * 86_400, ended: START - 3 * 86_400 + 60 });
const answers: Record<string, (body: { id: string; response: "dismissed" | "confirmed" }) => unknown> = {
  session: () => ({ name: "Sam", access: "incidents" }),
  "command/security_incidents": () => incidents,
  "command/security_incident": ({ id }) => (failing.includes(id) ? undefined : incidents.find((one) => one.id === id)),
  "command/respond_to_incident": ({ id, response }) => {
    incidents = incidents.map((one) => (one.id === id ? { ...one, response } : one));
    return incidents.find((one) => one.id === id);
  },
};

beforeEach(() => {
  space = room(1440, 732, "desk");
  still = false;
  incidents = [night, quiet, before];
  failing = [];
  vi.useFakeTimers({ shouldAdvanceTime: true, now: (START + 1800) * 1000 });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: still && query.includes("reduced-motion"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const result = answers[url.replace("/api/", "")]?.(JSON.parse(init.body as string));
    return result === undefined ? new Response("It could not be read", { status: 422 }) : new Response(JSON.stringify(result));
  });
});
afterEach(async () => {
  await pass(400);
  resetBridge();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const pass = (time: number) => act(() => vi.advanceTimersByTimeAsync(time));
const path = () => window.location.pathname;
async function open(address: string, ready: string) {
  window.history.replaceState(null, "", address);
  window.dispatchEvent(new PopStateEvent("popstate"));
  render(<BrowserApp />);
  const sheet = within(await screen.findByRole("dialog", { name: "Activity" }));
  await sheet.findByRole("heading", { name: ready });
  await pass(50);
  return sheet;
}
type Sheet = Awaited<ReturnType<typeof open>>;
const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
const slider = (sheet: Sheet) => sheet.getByRole("slider", { name: "Time" });
const time = (sheet: Sheet) => slider(sheet).getAttribute("aria-valuetext");

describe("one incident", () => {
  it("shows what is known, and tells it in words", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    expect(sheet.getByRole("list", { name: "What happened" })).toHaveTextContent("The alarm went off: Gate beam");
    expect(sheet.getByRole("button", { name: /Gate beam/ })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /^Camera 1: / })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /^Report/ })).toHaveTextContent("Time not recorded");
    expect(sheet.getByRole("button", { name: /^Answer/ })).toHaveTextContent("All fine");
  });

  it("plays by itself once the sheet is up, and pauses when anything is touched", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    await pass(600);
    expect(await sheet.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    await pass(1500);
    expect(Number(slider(sheet).getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    fireEvent.click(sheet.getByRole("button", { name: /^Camera 2: / }));
    expect(sheet.getByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(time(sheet)).toBe(`Today ${exactClock(START + 9)}`);
  });

  it("does not start playing on its own if the user already picked a moment while opening", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    fireEvent.click(sheet.getByRole("button", { name: /^Camera 2: / }));
    expect(time(sheet)).toBe(`Today ${exactClock(START + 9)}`);
    await pass(600);
    expect(sheet.getByRole("button", { name: "Play" })).toBeInTheDocument();
    expect(time(sheet)).toBe(`Today ${exactClock(START + 9)}`);
  });

  it("goes by the keys", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    key(" ");
    key("End");
    expect(time(sheet)).toBe(`Today ${exactClock(START + 320)}`);
    act(() => slider(sheet).focus());
    key("PageDown");
    key("PageDown");
    key("PageDown");
    key("PageDown");
    expect(time(sheet)).not.toBe(`Today ${exactClock(START + 320)}`);
    key("Home");
    expect(slider(sheet)).toHaveAttribute("aria-valuenow", "0");
    key("ArrowRight");
    expect(time(sheet)).toBe(`Today ${exactClock(START)}`);
    key("ArrowLeft");
    expect(slider(sheet)).toHaveAttribute("aria-valuenow", "0");
    key("s");
    expect(sheet.getByRole("button", { name: "Speed 2×" })).toBeInTheDocument();
  });

  it("leaves Space for playing after a press of the mouse, and for the button after one of the keyboard", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    const speed = sheet.getByRole("button", { name: /^Speed/ });
    act(() => speed.focus());
    fireEvent.click(speed);
    expect(speed).toHaveFocus();
    fireEvent(speed, Object.assign(new MouseEvent("click", { bubbles: true }), { pointerType: "mouse" }));
    expect(sheet.getByRole("button", { name: /^(Play|Pause)$/ })).toHaveFocus();
  });

  it("shows what the first look said only until there is a report", async () => {
    incidents = [night, { ...before, assessments: [look(before.started + 10, "medium")] }];
    const sheet = await open("/activity/a1", "People at the gate");
    key("End");
    expect(sheet.getByText("Report took over")).toBeInTheDocument();
    expect(sheet.getAllByText("Low threat")).toHaveLength(1);
    key("ArrowDown");
    await sheet.findByRole("heading", { name: "A van" });
    await pass(50);
    key("End");
    expect(sheet.getByText("Medium threat")).toBeInTheDocument();
    expect(sheet.queryByText("Report took over")).not.toBeInTheDocument();
  });

  it("moves with the finger on the bar, until it is let go", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    const bar = slider(sheet);
    bar.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    fireEvent.pointerDown(bar, { button: 0, pointerId: 1, clientX: 100 });
    expect(time(sheet)).toBe(`Today ${exactClock(START + 320)}`);
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 0 });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    fireEvent.pointerUp(bar, { pointerId: 1 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 100 });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
  });

  it("opens the incident at the picture picked, and comes back to it", async () => {
    window.history.replaceState(null, "", "/incidents/a1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "People at the gate" });
    await pass(200);
    key("a");
    const sheet = within(await screen.findByRole("dialog", { name: "Activity" }));
    await pass(50);
    fireEvent.click(sheet.getByRole("button", { name: `Camera 2 ${exactClock(START + 32)}` }));
    const at = time(sheet);
    fireEvent.click(sheet.getByRole("button", { name: `Open the incident at Camera 2, ${exactClock(START + 32)}` }));
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    await pass(600);
    act(() => window.history.forward());
    await pass(600);
    const again = within(await screen.findByRole("dialog", { name: "Activity" }));
    await waitFor(() => expect(time(again)).toBe(at));
    expect(again.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it.each(["Escape", "Back"])("leaves the incident at the moment reached, with %s", async (way) => {
    window.history.replaceState(null, "", "/incidents/a1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "People at the gate" });
    await pass(200);
    key("a");
    const sheet = within(await screen.findByRole("dialog", { name: "Activity" }));
    await pass(50);
    fireEvent.click(sheet.getByRole("button", { name: `Camera 2 ${exactClock(START + 32)}` }));
    if (way === "Back") act(() => window.history.back());
    else key(way);
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    await pass(600);
    expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull();
    expect(screen.getByRole("slider", { name: "Moment" })).toHaveAttribute("aria-valuetext", expect.stringContaining(exactClock(START + 32)));
  });

  it("clears a pinned camera when jumping to another part of the diagram", async () => {
    window.history.replaceState(null, "", "/incidents/a1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "People at the gate" });
    await pass(200);
    key("a");
    const sheet = within(await screen.findByRole("dialog", { name: "Activity" }));
    await pass(50);
    fireEvent.click(sheet.getByRole("button", { name: `Camera 2 ${exactClock(START + 32)}` }));
    fireEvent.click(sheet.getByRole("button", { name: /Gate beam/ }));
    key("Escape");
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    await pass(600);
    expect(screen.getByRole("button", { name: "Camera 2" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Camera 1" })).toHaveAttribute("aria-pressed", "true");
  });

  it("goes on following an incident that is still happening", async () => {
    incidents = [incidentDetail({ ...night, ended: null })];
    vi.setSystemTime((START + 60) * 1000);
    window.history.replaceState(null, "", "/incidents/a1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "People at the gate" });
    await pass(200);
    key("a");
    await screen.findByRole("dialog", { name: "Activity" });
    await pass(30_000);
    key("Escape");
    await waitFor(() => expect(path()).toBe("/incidents/a1"));
    await pass(600);
    expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Go to now" })).toBeNull();
  });

  it("goes to the incidents beside it, and to its day", async () => {
    const sheet = await open("/activity/a1", "People at the gate");
    expect(sheet.getByRole("button", { name: "Newer incident" })).toBeDisabled();
    key("ArrowDown");
    expect(await sheet.findByRole("heading", { name: "Cat on the wall" })).toBeInTheDocument();
    key("ArrowUp");
    expect(await sheet.findByRole("heading", { name: "People at the gate" })).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "Whole day" }));
    expect(await sheet.findByRole("heading", { name: "Today" })).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "Incident" }));
    await waitFor(() => expect(path()).toBe("/activity/a1"));
  });

  it("undoes an answer with Ctrl+Z while focus is in Activity", async () => {
    const sheet = await open("/activity/b2", "Cat on the wall");
    fireEvent.click(sheet.getByRole("button", { name: /All fine/ }));
    await pass(300);
    const pause = sheet.getByRole("button", { name: "Pause" });
    pause.focus();
    expect(fireEvent.keyDown(pause, { key: "z", ctrlKey: true })).toBe(false);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /Real concern/ })).toBeInTheDocument();
  });

  it("takes an answer, and plays it", async () => {
    const sheet = await open("/activity/b2", "Cat on the wall");
    fireEvent.click(sheet.getByRole("button", { name: /All fine/ }));
    await pass(300);
    expect(sheet.queryByRole("button", { name: /Real concern/ })).not.toBeInTheDocument();
    expect(sheet.getByRole("list", { name: "What happened" })).toHaveTextContent("Answer: All fine");
    expect(sheet.getByRole("button", { name: "Pause" })).toBeInTheDocument();
  });

  it("does not move by itself with reduced motion, and shows how it ended", async () => {
    still = true;
    const sheet = await open("/activity/a1", "People at the gate");
    await pass(1500);
    expect(sheet.queryByRole("button", { name: "Play" })).not.toBeInTheDocument();
    expect(time(sheet)).toBe(`Today ${exactClock(START + 320)}`);
    fireEvent.click(sheet.getByRole("button", { name: "Step back" }));
    fireEvent.click(sheet.getByRole("button", { name: "Step back" }));
    expect(time(sheet)).not.toBe(`Today ${exactClock(START + 320)}`);
  });

  it("says it is going on, and asks for no answer it would not take", async () => {
    space = room(390, 600, "phone");
    incidents = [incidentDetail({ id: "d4", title: "Someone outside", started: START + 1700, ended: null, startedBy: { kind: "alarm", camera: null, mode: "away", sensors: null }, events: [seen("camera_1", START + 1710, null)] })];
    const sheet = await open("/activity/d4", "Someone outside");
    await act(async () => slider(sheet).focus());
    key("End");
    await pass(100);
    expect(sheet.getByText("Now")).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "Answer: none yet. Open the incident" }));
    await waitFor(() => expect(path()).toBe("/incidents/d4"));
  });

  it("names the AI's marks on the time, once for looks that are close, and shows one siren for sensors that went off together", async () => {
    const sensors = [{ name: "Gate beam", at: START }, { name: "Back door", at: START + 2 }];
    incidents = [busy(2, 2, { id: "f6", title: "Two sensors", startedBy: { kind: "alarm", camera: null, mode: "away", sensors }, alarms: [{ at: START, sensors }] as never, assessments: [look(START + 40, "low"), look(START + 42, "low"), look(START + 250, "low")] })];
    const sheet = await open("/activity/f6", "Two sensors");
    const marks = (kind: string) => [...slider(sheet).querySelectorAll(`.activity-mark.is-${kind}`)];
    expect(marks("look").map(({ textContent }) => textContent)).toEqual(["AI", "", "AI"]);
    expect(marks("alarm").map((mark) => mark.querySelector("svg") !== null)).toEqual([true, false]);
    expect(marks("alarm")[1]).toHaveAttribute("title", "Back door");
  });

  it("walks the steps of a report, and says when there is no picture", async () => {
    incidents = [incidentDetail({ id: "e5", title: "A noise", started: START, ended: START + 60, report: report({ summary: [said("Nothing was seen.")], diagram: { steps: [{ at: START + 10, text: "A noise", cites: [] }, { at: START + 30, text: "It stopped", cites: [] }] } as never }) })];
    const sheet = await open("/activity/e5", "A noise");
    key(" ");
    expect(sheet.getByText("No picture saved")).toBeInTheDocument();
    const card = sheet.getByRole("button", { name: /^Report/ });
    fireEvent.click(card);
    expect(card).toHaveTextContent("A noise");
    fireEvent.click(card);
    expect(card).toHaveTextContent("It stopped");
  });

  it("says when an incident is gone, or could not be read", async () => {
    window.history.replaceState(null, "", "/activity/ff99");
    window.dispatchEvent(new PopStateEvent("popstate"));
    render(<BrowserApp />);
    expect(await screen.findByText("This incident is not here any more")).toBeInTheDocument();
  });

  it("ignores Activity shortcuts while a confirmation dialog is open or while the sheet is closing", async () => {
    incidents = [{ ...night, threat: "high", response: null, responses: [] }, quiet, before];
    const sheet = await open("/activity/a1", "People at the gate");
    fireEvent.click(sheet.getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("dialog", { name: "Mark a high threat as fine?" })).toBeInTheDocument();
    const beforeTime = time(sheet);
    key("ArrowDown");
    key("End");
    key("a");
    expect(path()).toBe("/activity/a1");
    expect(time(sheet)).toBe(beforeTime);
    expect(screen.getByRole("dialog", { name: "Mark a high threat as fine?" })).toBeInTheDocument();
    key("Escape");
    expect(screen.queryByRole("dialog", { name: "Mark a high threat as fine?" })).not.toBeInTheDocument();
    key("Escape");
    await waitFor(() => expect(path()).not.toBe("/activity/a1"));
    const closedAt = path();
    key("ArrowDown");
    expect(path()).toBe(closedAt);
  });
});

describe("a whole day", () => {
  it("shows its incidents, and opens the one it is at", async () => {
    const sheet = await open("/activity/day", "Today");
    expect(await sheet.findByText("2 incidents")).toBeInTheDocument();
    expect(sheet.getByRole("list", { name: "The day" })).toHaveTextContent("Cat on the wall");
    act(() => slider(sheet).focus());
    key("End");
    fireEvent.click(sheet.getByRole("button", { name: /^People at the gate/ }));
    await waitFor(() => expect(path()).toBe("/activity/a1"));
  });

  it("goes through the incidents of a camera, one at each press", async () => {
    const sheet = await open("/activity/day", "Today");
    const camera = await sheet.findByRole("button", { name: "Camera 1: 2" });
    fireEvent.click(camera);
    expect(camera).toHaveAttribute("aria-pressed", "true");
    const first = time(sheet);
    fireEvent.click(camera);
    expect(time(sheet)).not.toBe(first);
    key("ArrowRight");
    expect(camera).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(sheet.getByRole("button", { name: "All fine: 1" }));
    expect(time(sheet)).toBe(`Today ${exactClock(START + 320)}`);
  });

  it("goes to the days with something in them, and offers one when there is nothing", async () => {
    incidents = [before];
    const sheet = await open("/activity/day", "Today");
    expect(sheet.getByText("Nothing has happened today")).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: /^See / }));
    expect(await sheet.findByRole("heading", { name: "Thu 17 Dec" })).toBeInTheDocument();
    fireEvent.click(sheet.getByRole("button", { name: "Later day" }));
    expect(await sheet.findByRole("heading", { name: "Today" })).toBeInTheDocument();
  });

  it("still tells the day when one incident cannot be read", async () => {
    failing = ["b2"];
    const sheet = await open("/activity/day", "Today");
    await pass(600);
    expect(sheet.getByRole("list", { name: "The day" })).toHaveTextContent("Cat on the wall");
    expect(await sheet.findByRole("button", { name: "Pause" })).toBeInTheDocument();
  });
});
