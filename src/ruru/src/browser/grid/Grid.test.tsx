import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentDetail } from "../../app/api";
import { resetBridge } from "../../app/bridge";
import { dateValue } from "../../app/times";
import { incidentDetail } from "../../test/incidents";
import { APART_MS, UNDO_MS } from "../answers";
import BrowserApp from "../BrowserApp";
import { LIVE_MS } from "../useLive";
import { keepView } from "./view";

const settings = { frigateUrl: null, fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const nobody = { kind: "camera" as const, camera: null, mode: null, sensors: [] };
const picture = (token: string, after: number) => ({ token, camera: "front_gate", at: started + after });
const gate = incidentDetail({ id: "1000-ab", title: "Person climbed the gate", started, ended: started + 300, cameras: ["front_gate", "driveway"], threat: "high", picture: "p1", summary: "Someone climbed over.", startedBy: nobody, pictures: [picture("p0", 0), picture("p1", 60)] });
const cat: IncidentDetail = { ...gate, id: "900-ab", title: "Cat on the wall", started: started - 90_000, ended: started - 89_000, cameras: ["yard"], threat: "none", picture: null, summary: "", response: "dismissed", pictures: [], moments: [] };
const outside: IncidentDetail = { ...gate, id: "2000-ab", title: "Van outside", ended: null };

let answers: Record<string, (body: never) => unknown>;
let incidents: IncidentDetail[];
let given: { id: string; response: string }[];
let down: boolean;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.history.replaceState(null, "", "/incidents/all");
  incidents = [gate, cat];
  given = [];
  down = false;
  answers = {
    session: () => ({ name: "Sam", access: "incidents" }),
    "command/security_incidents": () => incidents,
    "command/security_incident": ({ id }: { id: string }) => incidents.find((one) => one.id === id),
    "command/respond_to_incident": (body: { id: string; response: "dismissed" }) => {
      given.push(body);
      incidents = incidents.map((one) => (one.id === body.id ? { ...one, response: body.response } : one));
      return incidents.find((one) => one.id === body.id);
    },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (down) return new Response("", { status: 502 });
    const path = url.replace("/api/", "");
    const result = answers[path]?.(JSON.parse(init.body as string) as never);
    return result === undefined ? new Response(`No answer for ${path}`, { status: 422 }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  act(() => void vi.runOnlyPendingTimers());
  window.localStorage.clear();
  resetBridge();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const pass = (time: number) => act(() => vi.advanceTimersByTimeAsync(time));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const lists = () => screen.queryAllByRole("list", { name: /^Incidents/ });
const links = () => lists().flatMap((list) => within(list).queryAllByRole("link"));
const listed = () => links().map((link) => link.querySelector("b")?.textContent);
const open = async () => {
  render(<BrowserApp />);
  await screen.findByRole("heading", { level: 1, name: "Incidents" });
};
const search = (value: string) => fireEvent.change(screen.getByLabelText("Search incidents"), { target: { value } });
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const count = () => document.querySelector(".grid-count")?.textContent;
const said = (text: string) => screen.queryByText(text, { selector: ".message *" });

describe("all incidents", () => {
  it("shows them as the server orders them, each with a link", async () => {
    await open();
    expect(listed()).toEqual(["Person climbed the gate", "Cat on the wall"]);
    const [first, second] = links();
    expect(first).toHaveAttribute("href", "/incidents/1000-ab");
    for (const part of ["2 cameras", "High", "To check", "2 pictures"]) expect(first).toHaveTextContent(part);
    expect(first.querySelector("img")).toHaveAttribute("src", "/files/1000-ab/p1.jpg");
    expect(second).not.toHaveTextContent("To check");
    expect(count()).toBe("2");
    expect(document.title).toBe("Incidents · Ruru");
    expect(screen.getByRole("link", { name: /^Incidents/ })).toHaveAttribute("aria-current", "page");
  });

  it("names the sensors that set off the alarm, and says when none is known", async () => {
    const alarm = (sensors: { name: string; at: number }[]) => ({ at: started, mode: "away" as const, sensors });
    const beam = alarm([{ name: "Main gate beam", at: started }]);
    incidents = [
      { ...gate, startedBy: { kind: "alarm", camera: null, ...beam }, alarms: [beam] },
      { ...cat, startedBy: { ...nobody, camera: "gate" }, alarms: [alarm([])] },
    ];
    await open();
    const [first, second] = links();
    expect(first).toHaveTextContent("Main gate beam");
    expect(second).toHaveTextContent("Sensor not known");
  });

  it("finds by words, threat, camera and day, and says how many", async () => {
    await open();
    search("wall cat");
    expect(listed()).toEqual(["Cat on the wall"]);
    expect(count()).toBe("1 of 2");
    expect(links()[0].querySelector("mark")).toHaveTextContent("Cat");
    choose("Threat", "high");
    expect(screen.getByRole("heading", { name: "Nothing matches" })).toBeInTheDocument();
    press("Show all");
    expect(listed()).toHaveLength(2);
    expect(count()).toBe("2");
    choose("Camera", "driveway");
    expect(listed()).toEqual(["Person climbed the gate"]);
    choose("Camera", "any");
    choose("Day", dateValue(cat.started));
    expect(listed()).toEqual(["Cat on the wall"]);
    expect(screen.getByRole("button", { name: "Filters, 1 chosen" })).toBeInTheDocument();
  });

  it("shows what is to be checked, and says when there is nothing", async () => {
    await open();
    press("To check");
    expect(listed()).toEqual(["Person climbed the gate"]);
    incidents = [cat];
    await pass(LIVE_MS + 100);
    expect(screen.getByRole("heading", { name: "Nothing to check" })).toBeInTheDocument();
  });

  it("keeps the search, the filters and the view when one was opened, and drops them in a new visit", async () => {
    await open();
    press("List");
    choose("Camera", "driveway");
    search("gate");
    press("Filters, 1 chosen");
    fireEvent.click(links()[0]);
    await screen.findByRole("heading", { level: 1, name: "Person climbed the gate" });
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/all"));
    expect(await screen.findByLabelText("Search incidents")).toHaveValue("gate");
    expect(screen.getByLabelText("Camera")).toHaveValue("driveway");
    expect(screen.getByRole("button", { name: "Filters, 1 chosen" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    expect(listed()).toEqual(["Person climbed the gate"]);
  });

  it("goes to the timeline by its button and by G", async () => {
    await open();
    press("Timeline");
    await waitFor(() => expect(window.location.pathname).not.toBe("/incidents/all"));
    await screen.findByRole("heading", { level: 1, name: "Person climbed the gate" });
    fireEvent.keyDown(document.body, { key: "g" });
    await screen.findByRole("heading", { level: 1, name: "Incidents" });
    fireEvent.keyDown(document.body, { key: "g" });
    await screen.findByRole("heading", { level: 1, name: "Person climbed the gate" });
  });

  it("says when there are none, what went wrong, or that there is no security agent", async () => {
    incidents = [];
    const { unmount } = render(<BrowserApp />);
    expect(await screen.findByRole("heading", { name: "No incidents yet" })).toBeInTheDocument();
    unmount();
    delete answers["command/security_incidents"];
    const failed = render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer for command/security_incidents");
    failed.unmount();
    answers = {
      session: () => ({ name: "Alex", access: "admin" }),
      "command/get_settings": () => settings,
      "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: false }),
    };
    window.history.replaceState(null, "", "/incidents/all");
    render(<BrowserApp />);
    expect(await screen.findByText(/needs Ruru’s Ubuntu .deb/)).toBeInTheDocument();
  });

  it.each(["Grid", "List"])("says in %s what Ruru is doing about an incident, until it is done", async (view) => {
    await open();
    press(view);
    incidents = [{ ...gate, doing: { what: "writing", since: gate.started, pictures: 2 } }, cat];
    await pass(LIVE_MS + 100);
    expect(links()[0]).toHaveTextContent("Writing the report");
    expect(links()[1]).not.toHaveTextContent("Writing the report");
    incidents = [gate, cat];
    await pass(LIVE_MS + 100);
    expect(links()[0]).not.toHaveTextContent("Writing the report");
  });

  it("follows along, and keeps the last list when Ruru can't be reached or fails", async () => {
    await open();
    incidents = [outside, gate, cat];
    await pass(LIVE_MS + 100);
    expect(listed()).toHaveLength(3);
    expect(links()[0]).toHaveTextContent("Happening now");
    down = true;
    await pass(LIVE_MS * 4);
    expect(screen.getByText(/^Can’t reach Ruru. Last updated/)).toBeInTheDocument();
    expect(listed()).toHaveLength(3);
    down = false;
    delete answers["command/security_incidents"];
    await pass(LIVE_MS * 4);
    expect(screen.getByRole("alert")).toHaveTextContent("This is the last list it sent.");
    expect(listed()).toHaveLength(3);
  });

  it("holds a new incident back while the page is scrolled, until it is asked for", async () => {
    await open();
    const box = document.querySelector(".grid-scroll") as Element;
    box.scrollTop = 600;
    fireEvent.scroll(box);
    incidents = [outside, gate, cat];
    await pass(LIVE_MS + 100);
    expect(listed()).toHaveLength(2);
    press("New: Van outside");
    expect(listed()).toEqual(["Van outside", "Person climbed the gate", "Cat on the wall"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });
});

describe("answering from the list", () => {
  const harmless: IncidentDetail = { ...cat, response: null };
  const van: IncidentDetail = { ...harmless, id: "800-ab", title: "Van turning round", threat: "low" };
  const row = (title: string) => within(screen.getByText(title, { selector: ".grid-row b" }).closest("li")!);
  const swipe = (title: string, by: number) => {
    const item = screen.getByText(title, { selector: ".grid-row b" }).closest("li")!;
    const touch = { pointerType: "touch", isPrimary: true, clientY: 100 };
    fireEvent.pointerDown(item, { ...touch, clientX: 100 });
    fireEvent.pointerMove(item, { ...touch, clientX: 100 + by / 2 });
    fireEvent.pointerMove(item, { ...touch, clientX: 100 + by });
    fireEvent.pointerUp(item, { ...touch, clientX: 100 + by });
  };

  beforeEach(() => {
    keepView("list");
    incidents = [gate, harmless, van];
  });

  it("puts them together by day, with the answers of each", async () => {
    incidents = [gate, cat];
    await open();
    expect(lists().map((list) => list.getAttribute("aria-label"))).toEqual(["Incidents, Today", expect.stringMatching(/^Incidents, (Yesterday|\w{3} \d+ \w{3})$/)]);
    expect(row("Person climbed the gate").getByRole("group", { name: "Your answer" })).toBeInTheDocument();
    expect(row("Cat on the wall").queryByRole("button")).not.toBeInTheDocument();
    expect(row("Cat on the wall").getByText("All fine")).toBeInTheDocument();
    search("someone");
    expect(row("Person climbed the gate").getByText("Someone")).toBeInTheDocument();
  });

  it("takes an answer in place and leaves the focus there, then saves it", async () => {
    await open();
    const fine = () => row("Cat on the wall").getByRole("button", { name: "All fine" });
    fine().focus();
    fireEvent.click(fine());
    expect(fine()).toHaveFocus();
    expect(fine()).toHaveAttribute("aria-pressed", "true");
    press("Undo");
    expect(fine()).toHaveAttribute("aria-pressed", "false");
    await pass(UNDO_MS);
    expect(given).toEqual([]);
    fireEvent.click(row("Person climbed the gate").getByRole("button", { name: "Real concern" }));
    await pass(UNDO_MS + 100);
    expect(given).toEqual([{ id: "1000-ab", response: "confirmed" }]);
    expect(row("Person climbed the gate").getByRole("button", { name: "Real concern" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps an answered one where it is under To check, until the filter changes", async () => {
    await open();
    press("To check");
    fireEvent.click(row("Person climbed the gate").getByRole("button", { name: "Real concern" }));
    await pass(UNDO_MS + LIVE_MS);
    expect(listed()).toEqual(["Person climbed the gate"]);
    press("All");
    press("To check");
    expect(listed()).toEqual([]);
  });

  it("only clears incidents that match the current search and filters", async () => {
    await open();
    press("To check");
    search("Cat");
    press("Clear");
    const question = within(screen.getByRole("dialog", { name: "One can wait" }));
    expect(question.getByText("Cat on the wall")).toBeInTheDocument();
    expect(question.queryByText("Van turning round")).not.toBeInTheDocument();
    fireEvent.click(question.getByRole("button", { name: "Mark 1 fine" }));
    await pass(UNDO_MS + 100);
    expect(given).toEqual([{ id: "900-ab", response: "dismissed" }]);
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
    search("");
    fireEvent.change(screen.getByLabelText("Threat"), { target: { value: "high" } });
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
  });

  it("clears the harmless ones together after showing them, and never the serious one", async () => {
    await open();
    press("To check");
    press("Clear");
    const question = within(screen.getByRole("dialog", { name: "2 can wait" }));
    expect(question.getAllByRole("checkbox")).toHaveLength(2);
    expect(question.queryByText("Person climbed the gate")).not.toBeInTheDocument();
    fireEvent.click(question.getByRole("checkbox", { name: /Van turning round/ }));
    expect(question.getByRole("button", { name: "Mark 1 fine" })).toBeEnabled();
    fireEvent.click(question.getByRole("checkbox", { name: /Cat on the wall/ }));
    expect(question.getByRole("button", { name: "None chosen" })).toBeDisabled();
    for (const box of question.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(question.getByRole("button", { name: "Mark all 2 fine" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(listed()).toEqual(["Person climbed the gate"]);
    expect(said("Marked 2 all fine")).toBeInTheDocument();
    press("Undo");
    await pass(1000);
    press("Clear");
    press("Mark all 2 fine");
    await pass(UNDO_MS + 100);
    expect(given.map(({ id }) => id)).toEqual(["900-ab", "800-ab"]);
  });

  it("saves at once when the page is put away or left", async () => {
    await open();
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "All fine" }));
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    await pass(10);
    hidden.mockRestore();
    expect(given).toHaveLength(1);
    await pass(1000);
    fireEvent.click(row("Van turning round").getByRole("button", { name: "All fine" }));
    fireEvent.click(links()[0]);
    await pass(10);
    expect(given).toHaveLength(2);
  });

  it("undoes the last answer with Ctrl+Z, but not while typing", async () => {
    await open();
    const fine = () => row("Cat on the wall").getByRole("button", { name: "All fine" });
    fireEvent.click(fine());
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText("Search incidents"), { key: "z", ctrlKey: true });
    expect(fine()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(row("Person climbed the gate").getByRole("button", { name: "All fine" }));
    expect(screen.getByRole("dialog", { name: "Mark a high threat as fine?" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(fine()).toHaveAttribute("aria-pressed", "true");
    press("Cancel");
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(fine()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("says when an answer was not saved, and saves it when asked again", async () => {
    const respond = answers["command/respond_to_incident"];
    delete answers["command/respond_to_incident"];
    await open();
    fireEvent.click(row("Cat on the wall").getByRole("button", { name: "All fine" }));
    await pass(UNDO_MS + 100);
    expect(screen.getByText("Not saved: Cat on the wall")).toBeInTheDocument();
    expect(row("Cat on the wall").getByRole("button", { name: "All fine" })).toHaveAttribute("aria-pressed", "false");
    answers["command/respond_to_incident"] = respond;
    press("Try again");
    await pass(100);
    expect(given).toEqual([{ id: "900-ab", response: "dismissed" }]);
  });

  it("asks once before a high threat is marked as fine, by button and by swipe", async () => {
    await open();
    const fine = row("Person climbed the gate").getByRole("button", { name: "All fine" });
    fine.focus();
    fireEvent.click(fine);
    const question = within(screen.getByRole("dialog", { name: "Mark a high threat as fine?" }));
    expect(question.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fine).toHaveFocus();
    await pass(APART_MS);
    swipe("Person climbed the gate", 150);
    expect(screen.getByRole("dialog", { name: "Mark a high threat as fine?" })).toBeInTheDocument();
    await pass(APART_MS + UNDO_MS);
    expect(given).toEqual([]);
    press("Yes, all fine");
    await pass(UNDO_MS + 100);
    expect(given).toEqual([{ id: "1000-ab", response: "dismissed" }]);
  });

  it("takes a swipe to the right as All fine, and a short one as nothing", async () => {
    await open();
    const pressed = () => row("Cat on the wall").getByRole("button", { name: "All fine" }).getAttribute("aria-pressed");
    swipe("Cat on the wall", 60);
    fireEvent.click(row("Cat on the wall").getByRole("link"));
    expect(window.location.pathname).toBe("/incidents/all");
    expect(pressed()).toBe("false");
    swipe("Cat on the wall", 150);
    fireEvent.click(row("Cat on the wall").getByRole("link"));
    expect(window.location.pathname).toBe("/incidents/all");
    expect(pressed()).toBe("true");
  });

  it("finishes a swipe when the row takes touch capture from its link", async () => {
    await open();
    const cat = row("Cat on the wall");
    const link = cat.getByRole("link");
    const item = link.closest("li")!;
    item.setPointerCapture = vi.fn();
    const touch = { pointerId: 3, pointerType: "touch", isPrimary: true, clientY: 100 };
    fireEvent.pointerDown(link, { ...touch, clientX: 60 });
    fireEvent.pointerMove(link, { ...touch, clientX: 140 });
    fireEvent.lostPointerCapture(link, touch);
    fireEvent.pointerUp(item, { ...touch, clientX: 210 });
    expect(cat.getByRole("button", { name: "All fine" })).toHaveAttribute("aria-pressed", "true");
  });

  it("captures horizontal touch swipes and springs back when pointer capture is lost", async () => {
    await open();
    const item = screen.getByRole("link", { name: /Cat on the wall/ }).closest("li")!;
    const capture = vi.fn();
    item.setPointerCapture = capture;
    fireEvent.pointerDown(item, { pointerId: 3, pointerType: "touch", isPrimary: true, clientX: 60, clientY: 100 });
    fireEvent.pointerMove(item, { pointerId: 3, pointerType: "touch", clientX: 140, clientY: 100 });
    expect(capture).toHaveBeenCalledWith(3);
    expect(item).toHaveClass("is-swiped");
    fireEvent.lostPointerCapture(item, { pointerId: 3 });
    expect(item).not.toHaveClass("is-swiped");
  });
});
