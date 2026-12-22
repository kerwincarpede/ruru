import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type IncidentDetail, type IncidentItem } from "../app/api";
import { resetBridge } from "../app/bridge";
import BrowserApp from "./BrowserApp";
import { exactClock } from "./times";
import { LIVE_MS } from "./useLive";
import { SKIP_MS } from "./watching";

const settings = { frigateUrl: null, fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const tokens = ["a", "b", "c"].map((letter) => letter.repeat(32));

const gate: IncidentItem = { id: "1000-ab", title: "Person climbed the gate", started, ended: started + 300, recent: false, cameras: ["front_gate", "driveway"], threat: "high", picture: tokens[1], summary: "Someone climbed over.", response: null, doing: null };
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
    "command/security_incidents": () => [gate],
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
const open = async () => {
  window.history.replaceState(null, "", "/incidents/1000-ab");
  render(<BrowserApp />);
  await screen.findByRole("heading", { level: 1, name: detail.title });
};
const moment = () => document.querySelector(".moment")!;
const viewer = () => within(screen.getByRole("region", { name: "Pictures and clips" }));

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
    expect(viewer().getByRole("img")).toHaveAttribute("alt", `Picture 2, Front gate, ${exactClock(started + 60)}`);
    const lead = within(screen.getByRole("heading", { name: "What happened" }).closest("section")!);
    fireEvent.click(lead.getByRole("button", { name: "Picture 1" }));
    expect(viewer().getByRole("img")).toHaveAttribute("src", `/files/1000-ab/${tokens[0]}.jpg`);
    // The driveway's is third in time, though it is listed second.
    fireEvent.click(lead.getByRole("button", { name: "Event 3 Alert: Person, Driveway" }));
    expect(moment()).toHaveTextContent(exactClock(started + 100));
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 3, Driveway/));
    // One that is gone is left out.
    const recorded = within(screen.getByRole("heading", { name: "What the cameras recorded" }).closest("section")!);
    expect(recorded.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText("Whether they left.")).toBeInTheDocument();
    expect(screen.getByText("The AI is fairly confident. Written by Ollama. It can be wrong.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Export" })).toHaveAttribute("href", "/files/1000-ab/report.html");
  });

  it("shows everything in order on the timeline, and marks the moment", async () => {
    await open();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Report" }), { key: "ArrowRight" });
    const lines = within(screen.getByRole("list", { name: "Timeline" })).getAllByRole("listitem");
    const parts = ["Request: Gate beam", "Alert: Person, Front gate 1 min 5 s", "Not assessed", "fairly confident", "Alert: Person, Driveway 30 s", "Nothing new, incident ended"];
    expect(lines).toHaveLength(parts.length);
    parts.forEach((part, index) => expect(lines[index]).toHaveTextContent(part));
    fireEvent.click(within(lines[4]).getByRole("button", { name: `Go to ${exactClock(started + 100)}` }));
    expect(lines[4]).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(lines[1]).getByRole("button", { name: /^Picture 2, / }));
    expect(lines[2]).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(lines[3]).getByRole("button", { name: `Go to ${exactClock(started + 70)}` }));
    expect(moment()).toHaveTextContent(exactClock(started + 70));
  });

  it("moves with the keyboard, except in a field or a dialog", async () => {
    await open();
    const key = (name: string, more = {}) => fireEvent.keyDown(document.body, { key: name, ...more });
    key("ArrowLeft");
    expect(moment()).toHaveTextContent(exactClock(started + 5));
    key("ArrowLeft");
    key("ArrowLeft");
    expect(moment()).toHaveTextContent(exactClock(started));
    key("ArrowRight", { shiftKey: true });
    expect(moment()).toHaveTextContent(exactClock(started + 1));
    fireEvent.keyDown(screen.getByRole("slider", { name: "Moment" }), { key: "End" });
    expect(moment()).toHaveTextContent(exactClock(started + 300));
    press("Delete");
    key("ArrowLeft");
    expect(moment()).toHaveTextContent(exactClock(started + 300));
  });

  it("goes where the lanes are pressed or dragged", async () => {
    await open();
    const lanes = screen.getByRole("slider", { name: "Moment" });
    const bar = lanes.querySelector('[data-event="1"]')!;
    // The names take the first 124 pixels.
    const tap = (target: Element, clientX: number) => {
      fireEvent.pointerDown(target, { clientX, button: 0 });
      fireEvent.pointerUp(target, { clientX });
    };
    tap(lanes.querySelector(`[data-picture="${tokens[0]}"]`)!, 124);
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
    tap(bar, 500);
    expect(lanes).toHaveAttribute("aria-valuetext", expect.stringMatching(/Driveway$/));
    const before = moment().textContent;
    fireEvent.pointerDown(bar, { clientX: 500, button: 0 });
    fireEvent.pointerMove(bar, { clientX: 502 });
    expect(moment().textContent).toBe(before);
    fireEvent.pointerMove(bar, { clientX: 700 });
    fireEvent.pointerUp(bar, { clientX: 700 });
    expect(moment().textContent).not.toBe(before);
    tap(lanes.querySelector('[data-assessment="1"]')!, 500);
    expect(moment()).toHaveTextContent(exactClock(started + 70));
    tap(lanes.querySelector('.request[data-event="0"]')!, 130);
    expect(moment()).toHaveTextContent(exactClock(started));
    fireEvent.pointerMove(bar, { clientX: 500, pointerType: "mouse" });
    expect(document.querySelector(".peek img")).toBeInTheDocument();
    fireEvent.pointerLeave(lanes);
    expect(document.querySelector(".peek")).toBeNull();
  });

  it("widens time, and shows the quiet parts when asked", async () => {
    answers["command/security_incident"] = () => ({ ...detail, ended: started + 4000, events: [...detail.events, { at: started + 3900, until: started + 3950, camera: "yard", what: "Cat" }] });
    await open();
    expect(document.querySelector(".fold")).toBeInTheDocument();
    press("Show quiet time");
    expect(document.querySelector(".fold")).toBeNull();
    press("Hide quiet time");
    const width = () => parseFloat(document.querySelector<HTMLElement>(".lanes-inner")!.style.width);
    const before = width();
    press("Zoom in");
    expect(width()).toBeGreaterThan(before * 1.7);
    press("Zoom out");
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
  });

  it("plays the clip of the picture shown, or of an event", async () => {
    await open();
    press(/^Play clip of event 2, Front gate/);
    const video = await screen.findByLabelText<HTMLVideoElement>("Clip from Front gate");
    const address = `/files/1000-ab/clip-${started + 5}-${started + 70}-front_gate.mp4`;
    expect(video).toHaveAttribute("src", address);
    expect(calls).toContainEqual({ path: address, headers: { Range: "bytes=0-0" } });
    // It starts at the picture, five seconds and more into the recording.
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(60);
    press("Speed, 1 times");
    expect(video.playbackRate).toBe(2);
    fireEvent.play(video);
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    video.currentTime = 12;
    fireEvent.timeUpdate(video);
    expect(moment()).toHaveTextContent(exactClock(started + 12));
    fireEvent.pause(video);
    fireEvent.ended(video);
    fireEvent.error(video);
    expect(screen.getByRole("alert")).toHaveTextContent("can’t play the clip");
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    press("Play clip of event 3");
    expect(await screen.findByLabelText("Clip from Driveway")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByLabelText("Clip from Driveway")).not.toBeInTheDocument();
  });

  it("plays one clip after another, past one that fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    clip = () => new Response("Frigate no longer has this recording.", { status: 410 });
    press("Play through");
    expect(await screen.findByRole("alert")).toHaveTextContent("Clip 1 of 2. Frigate no longer has this recording.");
    clip = () => new Response("", { status: 206 });
    await act(() => vi.advanceTimersByTimeAsync(SKIP_MS));
    const video = await screen.findByLabelText("Clip from Driveway");
    fireEvent.ended(video);
    expect(screen.getByRole("button", { name: "Play through" })).toBeInTheDocument();
  });

  it("plays a clip again that has been watched", async () => {
    await open();
    press("Play through");
    const first = await screen.findByLabelText("Clip from Front gate");
    press("Stop");
    press(/^Play clip/);
    const watched = await screen.findByLabelText("Clip from Front gate");
    expect(watched).not.toBe(first);
    fireEvent.ended(watched);
    press("Play through");
    await waitFor(() => expect(screen.getByLabelText("Clip from Front gate")).not.toBe(watched));
    fireEvent.ended(screen.getByLabelText("Clip from Front gate"));
    expect(await screen.findByLabelText("Clip from Driveway")).toBeInTheDocument();
  });

  it("lets a finger move through a clip on a phone", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    HTMLElement.prototype.scrollTo = vi.fn() as never;
    await open();
    press(/^Play clip/);
    const video = await screen.findByLabelText<HTMLVideoElement>("Clip from Front gate");
    const lanes = screen.getByRole("slider", { name: "Moment" });
    const moments = [];
    fireEvent.touchStart(lanes);
    for (const left of [60, 90, 120]) {
      lanes.scrollLeft = left;
      fireEvent.scroll(lanes);
      // Browsers tell the time after a move, playing or not.
      fireEvent.timeUpdate(video);
      moments.push(lanes.getAttribute("aria-valuenow"));
    }
    expect(new Set(moments).size).toBe(3);
  });

  it("says when the recording is gone, and asks to sign in again", async () => {
    clip = () => new Response("Frigate no longer has this recording.", { status: 410 });
    await open();
    press(/^Play clip/);
    expect(await screen.findByRole("alert")).toHaveTextContent("Frigate no longer has this recording.");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    clip = () => new Response("Sign in first.", { status: 401 });
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    press("Play clip of event 3");
    expect(await screen.findByLabelText("Remote access password")).toBeInTheDocument();
  });

  it("lets a recording not saved yet be tried again", async () => {
    clip = () => new Response("Frigate has not saved this recording yet.", { status: 409 });
    await open();
    press(/^Play clip/);
    expect(await screen.findByRole("alert")).toHaveTextContent("not saved this recording yet");
    clip = () => new Response("", { status: 206 });
    press("Try again");
    expect(await screen.findByLabelText("Clip from Front gate")).toBeInTheDocument();
  });

  it("follows one from its first event to its report", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const next = async (incident: unknown) => {
      answers["command/security_incident"] = () => incident;
      await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    };
    const event = { at: started, until: null, camera: "front_gate", what: "Person" };
    const going: IncidentDetail = { ...detail, title: "Person at the gate", cameras: ["front_gate"], ended: null, threat: null, picture: null, pictures: [], events: [event], assessments: [], report: null, doing: { what: "pictures", since: started, pictures: 0 } };
    answers["command/security_incident"] = () => going;
    window.history.replaceState(null, "", "/incidents/1000-ab");
    render(<BrowserApp />);
    expect(await screen.findByText(/still going on/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    for (const text of ["Not assessed yet", "Getting pictures from Frigate…", "Getting the first picture…", /^The AI has not answered yet/]) expect(screen.getByText(text)).toBeInTheDocument();

    const seen: IncidentDetail = { ...going, pictures: detail.pictures.slice(0, 1), doing: { what: "looking", since: started, pictures: 1 } };
    await next(seen);
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
    expect(screen.getByText("Looking at 1 picture")).toBeInTheDocument();
    // It follows the newest picture until another is chosen.
    await next({ ...seen, pictures: detail.pictures.slice(0, 2) });
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 2,/));
    fireEvent.click(screen.getByRole("button", { name: "Picture 1" }));
    await next({ ...seen, pictures: detail.pictures, assessments: [detail.assessments[1]], threat: "high", doing: null });
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
    expect(screen.getByText("Watching. The AI looks again when something changes.")).toBeInTheDocument();
    expect(screen.getByText("They climb over. It looks like a break-in.")).toBeInTheDocument();
    press("1 new. Show latest");
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 3,/));

    // The report's parts come one by one. What the AI saw stays until the summary is there.
    const report = { ...detail.report!, finished: false, threat: null, confidence: null, summary: [], conclusions: [], uncertainties: [] };
    const writing = { ...detail, doing: { what: "writing", since: started + 300, pictures: 3 } };
    await next({ ...writing, report });
    expect(screen.getByText("Writing the report from 3 pictures…")).toBeInTheDocument();
    expect(screen.getByText("They climb over. It looks like a break-in.")).toBeInTheDocument();
    expect(screen.getByText("A person pulls at the gate.")).toBeInTheDocument();
    await next({ ...writing, report: { ...report, summary: detail.report!.summary } });
    expect(screen.queryByText("They climb over. It looks like a break-in.")).not.toBeInTheDocument();
    expect(screen.getByText("Someone climbed over the gate.")).toBeInTheDocument();
    answers["command/security_incident"] = () => new Failure(502, "");
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(screen.getByRole("alert")).toHaveTextContent(/^Ruru can’t be reached.*Nothing new since/);
    await next(detail);
    expect(screen.queryByText(/^Writing the report/)).not.toBeInTheDocument();
    expect(screen.getByText("The report is finished.")).toBeInTheDocument();
  });

  it("follows the pictures of a report on recent events as they come", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const coming: IncidentDetail = { ...detail, recent: true, threat: null, picture: tokens[0], pictures: detail.pictures.slice(0, 1), assessments: [], report: { ...detail.report!, finished: false, threat: null, confidence: null, summary: [], observations: [], conclusions: [] }, doing: { what: "pictures", since: started + 300, pictures: 0 } };
    answers["command/security_incident"] = () => coming;
    await open();
    expect(screen.getByText("Not assessed yet")).toBeInTheDocument();
    answers["command/security_incident"] = () => ({ ...coming, pictures: detail.pictures });
    await act(() => vi.advanceTimersByTimeAsync(LIVE_MS + 100));
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 3,/));
    expect(screen.queryByRole("button", { name: /Show latest/ })).not.toBeInTheDocument();
  });

  it("never calls one without an answer from the AI safe", async () => {
    answers["command/security_incident"] = () => ({ ...detail, threat: null, assessments: [detail.assessments[0]], report: { ...detail.report, threat: null, why: "No answer." } });
    await open();
    expect(screen.getByText("Not assessed: No answer.")).toBeInTheDocument();
    expect(screen.getByText("This does not mean it is safe. Look at the pictures yourself.")).toBeInTheDocument();
    expect(screen.queryByText("What it probably means")).not.toBeInTheDocument();
  });

  it("saves an answer, or says why it could not", async () => {
    answers["command/respond_to_incident"] = () => new Failure(422, "No room left.");
    await open();
    press("Confirm");
    expect(await screen.findByRole("alert")).toHaveTextContent("No room left.");
    answers["command/respond_to_incident"] = ({ response }: { response: "dismissed" }) => ({ ...detail, response, responses: [{ response, at: started + 400 }] });
    press("Dismiss");
    expect(await screen.findByRole("button", { name: "Dismissed" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/^Dismissed, 1 min after it ended/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(screen.getByText(/^You answered:/)).toHaveTextContent("You answered: dismissed");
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
    expect(await screen.findByText("Deleted.")).toBeInTheDocument();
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
