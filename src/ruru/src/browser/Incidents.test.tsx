import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentDetail, type IncidentItem } from "../app/api";
import { resetBridge } from "../app/bridge";
import BrowserApp from "./BrowserApp";
import { LIVE_MS } from "./useLive";

const settings = { frigateUrl: null, fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const tokens = ["a", "b", "c"].map((letter) => letter.repeat(32));

const gate: IncidentItem = { id: "1000-ab", title: "Person climbed the gate", started, ended: started + 300, recent: false, cameras: ["front_gate", "driveway"], threat: "high", picture: tokens[1], summary: "Someone climbed over.", response: null };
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
    why: "",
    model: "Ollama",
  },
};

class Failure {
  constructor(readonly status: number, readonly text: string) {}
}
let answers: Record<string, (body: never) => unknown>;
let calls: { path: string; body?: unknown; headers?: unknown }[];
let clip: () => Response | Promise<Response>;

beforeEach(() => {
  window.history.replaceState(null, "", "/incidents");
  calls = [];
  clip = () => new Response("", { status: 206 });
  answers = {
    browsers: () => [],
    "sign-in": () => null,
    "command/get_settings": () => settings,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: true }),
    "command/security_incidents": () => [gate, cat],
    "command/security_incident": () => detail,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("/files/")) {
      calls.push({ path: url, headers: init.headers });
      return clip();
    }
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

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const listed = async () => within(await screen.findByRole("list", { name: "Incidents" })).getAllByRole("link").map((link) => link.querySelector("b")?.textContent);
const open = async () => {
  window.history.replaceState(null, "", "/incidents/1000-ab");
  render(<BrowserApp />);
  await screen.findByRole("heading", { level: 1, name: detail.title });
};
const viewer = () => within(screen.getByRole("region", { name: "Pictures and clips" }));

describe("the list of incidents", () => {
  it("shows them as the server orders them, each with a link", async () => {
    render(<BrowserApp />);
    expect(await listed()).toEqual(["Person climbed the gate", "Cat on the wall"]);
    const [first, second] = within(screen.getByRole("list", { name: "Incidents" })).getAllByRole("link");
    expect(first).toHaveAttribute("href", "/incidents/1000-ab");
    expect(first).toHaveTextContent("Front gate, Driveway. ");
    expect(first).toHaveTextContent("High threat");
    expect(first.querySelector("img")).toHaveAttribute("src", `/files/1000-ab/${tokens[1]}.jpg`);
    expect(second).toHaveTextContent("No threatDismissed");
    expect(document.title).toBe("Incidents · Ruru");
    expect(screen.getByRole("link", { name: "Incidents" })).toHaveAttribute("aria-current", "true");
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
    fireEvent.click(screen.getByRole("link", { name: /^Person climbed the gate/ }));
    await screen.findByRole("heading", { level: 1, name: detail.title });
    fireEvent.click(screen.getByRole("link", { name: "Incidents", current: false }));
    expect(await listed()).toEqual(["Person climbed the gate"]);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2001-01-01" } });
    expect(screen.getByText("No incidents match.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "" } });
    press("All");
    expect(await listed()).toHaveLength(1);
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

describe("an incident", () => {
  it("opens from its address after signing in", async () => {
    let signedIn = false;
    answers["command/get_settings"] = () => (signedIn ? settings : new Failure(401, "Sign in first."));
    answers["sign-in"] = () => {
      signedIn = true;
      return null;
    };
    window.history.replaceState(null, "", "/incidents/1000-ab");
    render(<BrowserApp />);
    fireEvent.change(await screen.findByLabelText("Remote access password"), { target: { value: "right" } });
    press("Sign in");
    expect(await screen.findByRole("heading", { level: 1, name: detail.title })).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "command/security_incident", body: { id: "1000-ab" } });
    expect(document.title).toBe("Person climbed the gate · Ruru");
  });

  it("opens the picture or event a statement cites", async () => {
    await open();
    expect(viewer().getByRole("img")).toHaveAttribute("alt", "Picture 2, Front gate");
    const claim = screen.getByText(/^Someone climbed over the gate/);
    fireEvent.click(within(claim).getByRole("button", { name: "Picture 1" }));
    expect(viewer().getByRole("img")).toHaveAttribute("src", `/files/1000-ab/${tokens[0]}.jpg`);
    // The driveway's is third in time, though it is listed second.
    fireEvent.click(within(claim).getByRole("button", { name: "Event 3" }));
    expect(document.activeElement).toHaveTextContent("Alert: Person, Driveway");
    expect(within(screen.getByText(/^A person pulls/)).getAllByRole("button")).toHaveLength(1);
    press(/^Picture 3, Driveway/);
    expect(viewer().getByText(/^Picture 3: Driveway/)).toBeInTheDocument();
  });

  it("shows the timeline, assessments and what is uncertain", async () => {
    await open();
    const lines = screen.getAllByRole("listitem").map((line) => line.textContent);
    expect(lines).toContain("Whether they left.");
    for (const part of ["Request: Gate beam", "AI: not assessed, The AI did not answer.", "AI: high threat, Person climbed the gate", "Nothing new, incident ended"]) {
      expect(lines.some((line) => line?.includes(part)), part).toBe(true);
    }
    expect(screen.getByText(/, fairly confident$/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Export" })).toHaveAttribute("href", "/files/1000-ab/report.html");
  });

  it("plays the clip of the picture shown, or of an event", async () => {
    await open();
    press("Play clip");
    const video = await screen.findByLabelText("Clip from Front gate");
    const address = `/files/1000-ab/clip-${started + 5}-${started + 70}-front_gate.mp4`;
    expect(video).toHaveAttribute("src", address);
    expect(calls).toContainEqual({ path: address, headers: { Range: "bytes=0-0" } });
    fireEvent.error(video);
    expect(screen.getByRole("alert")).toHaveTextContent("can’t play the clip");
    press("Play clip of event 3");
    expect(await screen.findByLabelText("Clip from Driveway")).toBeInTheDocument();
  });

  it("says when the recording is gone, and asks to sign in again", async () => {
    clip = () => new Response("Frigate no longer has this recording.", { status: 410 });
    await open();
    press("Play clip");
    expect(await screen.findByRole("alert")).toHaveTextContent("Frigate no longer has this recording.");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    clip = () => new Response("Sign in first.", { status: 401 });
    press("Play clip of event 3");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
  });

  it("lets a recording not saved yet be tried again", async () => {
    clip = () => new Response("Frigate has not saved this recording yet.", { status: 409 });
    await open();
    press("Play clip");
    expect(await screen.findByRole("alert")).toHaveTextContent("not saved this recording yet");
    clip = () => new Response("", { status: 206 });
    press("Try again");
    expect(await screen.findByLabelText("Clip from Front gate")).toBeInTheDocument();
  });

  it("follows an open one until its report is in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const going: IncidentDetail = { ...detail, title: "Person at the gate", ended: null, threat: null, assessments: [], report: null };
    answers["command/security_incident"] = () => going;
    window.history.replaceState(null, "", "/incidents/1000-ab");
    render(<BrowserApp />);
    expect(await screen.findByText(/still going on/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.getByText("The report comes when the incident is over.")).toBeInTheDocument();
    answers["command/security_incident"] = () => ({ ...detail, report: { ...detail.report, finished: false, threat: null } });
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(screen.getByText("The report is being written.")).toBeInTheDocument();
    expect(screen.getByText(/^They climb over\./, { selector: ".incident-claim:first-of-type" })).toBeInTheDocument();
    answers["command/security_incident"] = () => ({ ...detail, report: { ...detail.report, threat: null, why: "No answer." } });
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(screen.getByText(/^Not assessed: No answer\. This does not mean it is safe/)).toBeInTheDocument();
  });

  it("saves an answer, or says why it could not", async () => {
    answers["command/respond_to_incident"] = () => new Failure(422, "No room left.");
    await open();
    press("Confirm");
    expect(await screen.findByRole("alert")).toHaveTextContent("No room left.");
    answers["command/respond_to_incident"] = ({ response }: { response: "dismissed" }) => ({ ...detail, response, responses: [{ response, at: started + 400 }] });
    press("Dismiss");
    expect(await screen.findByRole("button", { name: "Dismissed" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("You answered: dismissed")).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "command/respond_to_incident", body: { id: "1000-ab", response: "dismissed" } });
  });

  it("deletes only after asking", async () => {
    answers["command/delete_security_report"] = () => null;
    await open();
    press("Delete");
    press("Keep it");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.map(({ path }) => path)).not.toContain("command/delete_security_report");
    press("Delete");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents"));
    expect(calls).toContainEqual({ path: "command/delete_security_report", body: { id: "1000-ab" } });
  });

  it("leaves the page opened during a delete alone", async () => {
    let finish = () => {};
    answers["command/delete_security_report"] = () => new Promise((resolve) => (finish = () => resolve(null)));
    await open();
    press("Delete");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await screen.findByRole("heading", { level: 1, name: "Settings" });
    await act(async () => {
      finish();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(window.location.pathname).toBe("/settings");
  });

  it("says when it is no longer there", async () => {
    answers["command/security_incident"] = () => new Failure(422, "That incident is no longer here.");
    window.history.replaceState(null, "", "/incidents/1-a");
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("That incident is no longer here.");
  });
});
