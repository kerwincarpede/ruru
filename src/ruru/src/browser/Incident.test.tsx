import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type Diagram as Drawing, type IncidentDetail, type IncidentItem } from "../app/api";
import { resetBridge } from "../app/bridge";
import BrowserApp from "./BrowserApp";
import { APART_MS } from "./answers";
import { STEP_MS } from "./walk";
import { exactClock } from "../app/times";
import { LIVE_MS } from "./useLive";
import { SKIP_MS } from "./watching";

const settings = { frigateUrl: null, fullScreen: true, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };
const started = Math.floor(Date.now() / 1000) - 600;
const tokens = ["a", "b", "c"].map((letter) => letter.repeat(32));

const gate: IncidentItem = { id: "1000-ab", title: "Person climbed the gate", started, ended: started + 300, recent: false, cameras: ["front_gate", "driveway"], threat: "high", picture: tokens[1], summary: "Someone climbed over.", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [] };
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
let calls: { path: string; body?: unknown; headers?: unknown }[];
let clip: () => Response | Promise<Response>;

beforeEach(() => {
  window.history.replaceState(null, "", "/incidents");
  calls = [];
  clip = () => new Response("", { status: 206 });
  answers = {
    session: () => ({ name: "Alex", access: "admin" }),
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
const pressFine = async () => {
  press("All fine");
  await act(() => new Promise((done) => setTimeout(done, APART_MS + 10)));
  press("Yes, all fine");
};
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
    answers.session = () => (signedIn ? { name: "Alex", access: "admin" } : new Failure(401, "Sign in first."));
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

  it("says in one line what set off the alarm", async () => {
    answers["command/security_incident"] = () => ({ ...detail, alarms: [{ at: started + 60, mode: "away", sensors: [{ name: "Main gate beam", at: started + 60 }] }] });
    await open();
    expect(screen.getByText("Alarm: Main gate beam")).toBeInTheDocument();
  });

  it("opens the picture or event a statement cites", async () => {
    await open();
    expect(viewer().getByRole("img")).toHaveAttribute("alt", `Picture 2, Front gate, ${exactClock(started + 60)}`);
    const lead = within(screen.getByRole("heading", { name: "What happened" }).closest("section")!);
    fireEvent.click(lead.getByRole("button", { name: "Picture 1" }));
    expect(viewer().getByRole("img")).toHaveAttribute("src", `/files/1000-ab/${tokens[0]}.jpg`);
    fireEvent.click(lead.getByRole("button", { name: "Event 3 Alert: Person, Driveway" }));
    expect(moment()).toHaveTextContent(exactClock(started + 100));
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 3, Driveway/));
    const recorded = within(screen.getByRole("heading", { name: "What the cameras recorded" }).closest("details")!);
    expect(recorded.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText("Whether they left.")).toBeInTheDocument();
    const trust = within(screen.getByRole("region", { name: "Who wrote this" }));
    expect(trust.getByText("The AI is fairly confident.")).toBeInTheDocument();
    expect(trust.getByText("Ollama")).toBeInTheDocument();
    expect(trust.queryByText("Checked by")).not.toBeInTheDocument();
    press("More");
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
    press("More");
    press("Delete");
    key("ArrowLeft");
    expect(moment()).toHaveTextContent(exactClock(started + 300));
  });

  it("goes where the lanes are pressed or dragged", async () => {
    await open();
    const lanes = screen.getByRole("slider", { name: "Moment" });
    const bar = lanes.querySelector('[data-event="1"]')!;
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
    press("Close clip");
    expect(screen.queryByLabelText("Clip from Driveway")).not.toBeInTheDocument();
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

  it("leaves the lanes out on a phone, and keeps the rest of the timeline", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.startsWith("(max-width"), addEventListener() {}, removeEventListener() {} }));
    await open();
    expect(screen.queryByRole("button", { name: "Play through" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(screen.queryByRole("slider", { name: "Moment" })).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Timeline" })).toBeInTheDocument();
    press("Play through");
    expect(await screen.findByLabelText("Clip from Front gate")).toBeInTheDocument();
    press("Previous picture or event");
    expect(screen.queryByLabelText("Clip from Front gate")).not.toBeInTheDocument();
  });

  describe("with the picture filling the screen", () => {
    const words = () => document.querySelector(".picture-words");
    const shown = () => document.querySelector<HTMLElement>("[data-current]")!;
    const area = () => document.querySelector(".picture-area")!;
    const key = (name: string) => fireEvent.keyDown(document.body, { key: name });
    const touch = (kind: "Down" | "Move" | "Up", pointerId: number, clientX: number, clientY = 100) => fireEvent[`pointer${kind}`](area(), { pointerId, clientX, clientY, button: 0 });
    beforeEach(async () => {
      await open();
      screen.getByRole("button", { name: "Full screen" }).focus();
      press("Full screen");
    });

    it("says what it is, and goes on with the keyboard", () => {
      expect(screen.getByRole("dialog", { name: "Picture" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
      expect(words()).toHaveTextContent(`${exactClock(started + 60)} Front gate Picture 2 of 3`);
      key("ArrowRight");
      expect(words()).toHaveTextContent("Driveway Picture 3 of 3");
      expect(screen.getByRole("button", { name: "Next picture" })).toHaveAttribute("aria-disabled", "true");
      key("ArrowRight");
      expect(words()).toHaveTextContent("Picture 3 of 3");
      press("Previous picture");
      key("ArrowLeft");
      expect(words()).toHaveTextContent("Picture 1 of 3");
      key("Escape");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Full screen" })).toHaveFocus();
      expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
    });

    it("zooms with a button, the keyboard and the wheel", () => {
      press("Zoom in on the picture");
      expect(shown().style.transform).toContain("scale(2.5)");
      key("ArrowRight");
      expect(words()).toHaveTextContent("Picture 2 of 3");
      press("Show the whole picture");
      expect(shown().style.transform).toContain("scale(1)");
      key("+");
      expect(shown().style.transform).toContain("scale(1.5)");
      key("0");
      expect(shown().style.transform).toContain("scale(1)");
      fireEvent.wheel(area(), { deltaY: -100 });
      expect(shown().style.transform).toContain("scale(1.2)");
      key("-");
      expect(shown().style.transform).toContain("scale(1)");
      key("x");
      press("Close");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("turns with a swipe, and zooms with a double tap or two fingers", () => {
      touch("Down", 1, 300);
      touch("Move", 1, 200);
      expect(shown().style.transform).toContain("translate(-100px");
      touch("Up", 1, 200);
      expect(words()).toHaveTextContent("Picture 3 of 3");
      touch("Down", 1, 200);
      touch("Move", 1, 205);
      touch("Up", 1, 205);
      expect(words()).toHaveTextContent("Picture 3 of 3");
      touch("Down", 1, 200);
      touch("Up", 1, 200);
      expect(shown().style.transform).toContain("scale(2.5)");
      touch("Down", 1, 200);
      touch("Move", 1, 90);
      touch("Up", 1, 90);
      expect(words()).toHaveTextContent("Picture 3 of 3");
      press("Show the whole picture");
      touch("Down", 1, 100);
      touch("Down", 2, 200);
      touch("Move", 2, 300);
      expect(shown().style.transform).toContain("scale(2)");
      touch("Up", 2, 300);
      touch("Up", 1, 100);
      expect(words()).toHaveTextContent("Picture 3 of 3");
    });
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
    expect(screen.getByRole("group", { name: "Is this fine?" })).toBeInTheDocument();
    press("More");
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("link", { name: "Export" })).not.toBeInTheDocument();
    for (const text of ["Not assessed yet", "Getting pictures from Frigate…", "Getting the first picture…", /^The AI has not answered yet/]) expect(screen.getByText(text)).toBeInTheDocument();

    const seen: IncidentDetail = { ...going, pictures: detail.pictures.slice(0, 1), doing: { what: "looking", since: started, pictures: 1 } };
    await next(seen);
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
    expect(screen.getByText("Looking at 1 picture")).toBeInTheDocument();
    await next({ ...seen, pictures: detail.pictures.slice(0, 2) });
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 2,/));
    fireEvent.click(screen.getByRole("button", { name: "Picture 1" }));
    await next({ ...seen, pictures: detail.pictures, assessments: [detail.assessments[1]], threat: "high", doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [] });
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
    expect(screen.getByText("Watching. The AI looks again when something changes.")).toBeInTheDocument();
    expect(screen.getByText("They climb over. It looks like a break-in.")).toBeInTheDocument();
    press("1 new. Show latest");
    expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 3,/));

    const report = { ...detail.report!, finished: false, threat: null, confidence: null, summary: [], conclusions: [], uncertainties: [] };
    const writing = { ...detail, doing: { what: "writing", since: started + 300, pictures: 3 } };
    await next({ ...writing, report });
    expect(screen.getByText("Writing the report from 3 pictures…")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Stages" })).getByText("Writing")).toHaveAttribute("aria-current", "step");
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
    expect(screen.getByText("The report is ready. This page is complete.")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Stages" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("group", { name: "Was this all fine?" })).toBeInTheDocument();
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

  it("saves an answer, or says why it could not, and lets it be changed", async () => {
    answers["command/respond_to_incident"] = () => new Failure(422, "No room left.");
    await open();
    expect(screen.getByRole("group", { name: "Was this all fine?" })).toBeInTheDocument();
    press("Real concern");
    expect(await screen.findByRole("alert")).toHaveTextContent("No room left.");
    answers["command/respond_to_incident"] = ({ response }: { response: "dismissed" }) => ({ ...detail, response, responses: [{ response, at: started + 400, by: "Sam" }] });
    await pressFine();
    const bar = within(screen.getByRole("region", { name: "Your answer" }));
    expect(await bar.findByText("says Sam", { exact: false })).toBeInTheDocument();
    expect(bar.getByText("All fine")).toBeInTheDocument();
    expect(bar.getByText("That was the last one. Nothing else needs you.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(/^All fine, 1 min after it ended/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(screen.getByText(/^Sam answered:/)).toHaveTextContent("Sam answered: all fine");
    expect(calls).toContainEqual({ path: "command/respond_to_incident", body: { id: "1000-ab", response: "dismissed" } });

    const change = screen.getByRole("button", { name: "Change" });
    expect(change).toHaveFocus();
    fireEvent.click(change);
    const given = screen.getByRole("button", { name: "All fine" });
    expect(given).toHaveAttribute("aria-pressed", "true");
    expect(given).toHaveFocus();
    const before = calls.filter(({ path }) => path === "command/respond_to_incident").length;
    fireEvent.click(given);
    await waitFor(() => expect(screen.getByRole("button", { name: "Change" })).toHaveFocus());
    expect(calls.filter(({ path }) => path === "command/respond_to_incident")).toHaveLength(before);
    press("Change");
    answers["command/respond_to_incident"] = () => ({ ...detail, response: "confirmed", responses: [{ response: "confirmed", at: started + 500, by: "Alex" }] });
    press("Real concern");
    expect(await bar.findByText("says Alex", { exact: false })).toBeInTheDocument();
    expect(bar.getByText("Real concern")).toBeInTheDocument();
  });

  it("asks once before a high threat is marked as fine", async () => {
    await open();
    press("All fine");
    expect(screen.getByRole("group", { name: "Mark a high threat as fine?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    press("Yes, all fine");
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(screen.getByRole("button", { name: "All fine" })).toHaveFocus();
    press("All fine");
    press("Cancel");
    expect(screen.getByRole("group", { name: "Was this all fine?" })).toBeInTheDocument();
    expect(calls.filter(({ path }) => path === "command/respond_to_incident")).toHaveLength(0);
  });

  it("goes on to the next one without an answer", async () => {
    const other = { ...gate, id: "900-cd", title: "Car at the gate" };
    answers["command/security_incidents"] = () => [{ ...gate, id: "1100-ef", title: "Fox" }, gate, { ...gate, id: "950-x", response: "dismissed" }, other];
    answers["command/security_incident"] = ({ id }: { id: string }) => (id === other.id ? { ...detail, ...other } : detail);
    answers["command/respond_to_incident"] = ({ response }: { response: "dismissed" }) => ({ ...detail, response, responses: [{ response, at: started + 400, by: null }] });
    await open();
    await screen.findByText(/to check$/);
    await pressFine();
    const next = await screen.findByRole("link", { name: "Next: Car at the gate 2 left" });
    expect(next).toHaveFocus();
    expect(screen.getByText("Saved: All fine. Next: Car at the gate")).toBeInTheDocument();
    fireEvent.click(next, { ctrlKey: true });
    expect(window.location.pathname).toBe("/incidents/1000-ab");
    fireEvent.click(next);
    const title = await screen.findByRole("heading", { level: 1, name: "Car at the gate" });
    expect(window.location.pathname).toBe("/incidents/900-cd");
    expect(title).toHaveFocus();
    expect(screen.getByRole("group", { name: "Was this all fine?" })).toBeInTheDocument();
  });

  it("previews what a statement cites", async () => {
    await open();
    const lead = within(screen.getByRole("heading", { name: "What happened" }).closest("section")!);
    const peek = () => document.querySelector(".cite-peek");
    const picture = lead.getByRole("button", { name: "Picture 1" });
    fireEvent.pointerEnter(picture, { pointerType: "touch" });
    expect(peek()).toBeNull();
    fireEvent.pointerEnter(picture, { pointerType: "mouse" });
    expect(peek()).toHaveTextContent(`Picture 1 ${exactClock(started)}, Front gate`);
    expect(peek()!.querySelector("img")).toHaveAttribute("src", `/files/1000-ab/${tokens[0]}.jpg`);
    expect(document.querySelector(".ghost")).toBeInTheDocument();
    fireEvent.pointerLeave(picture);
    expect(peek()).toBeNull();
    const event = lead.getByRole("button", { name: /^Event 3/ });
    vi.spyOn(event, "matches").mockReturnValue(true);
    fireEvent.focus(event);
    expect(peek()).toHaveTextContent("Event 3 Alert: Person, Driveway");
    fireEvent.click(event);
    expect(peek()).toBeNull();
  });

  describe("with a diagram", () => {
    const diagram: Drawing = {
      places: [
        { name: "Street", kind: "outside", column: 2, row: 1 },
        { name: "Front gate", kind: "gate", column: 2, row: 2 },
        { name: "Lawn", kind: "open", column: 1, row: 3 },
        { name: "Garage", kind: "building", column: 3, row: 3 },
      ],
      actors: [{ name: "Person in a coat", picture: "close-1" }, { name: "Dog", picture: null }],
      steps: [
        { at: started, actor: 0, place: 0, text: "Waits outside", seen: true, cites: [{ picture: tokens[0] }] },
        { at: started + 20, actor: null, place: 1, text: "Gate opens", seen: false, cites: [{ event: 2 }] },
        { at: started + 60, actor: 0, place: 1, text: "Walks in", seen: true, cites: [{ picture: tokens[1] }] },
        { at: started + 90, actor: 1, place: 2, text: "Runs about", seen: false, cites: [] },
        { at: started + 120, actor: 0, place: 3, text: "Opens the garage", seen: true, cites: [{ picture: tokens[2] }] },
      ],
    };
    const drawn: IncidentDetail = { ...detail, report: { ...detail.report!, diagram, reviewer: "Second", corrected: "Added the dog." } };
    const steps = () => within(screen.getByRole("list", { name: "Step by step" })).getAllByRole("listitem");
    const now = () => screen.getByRole("list", { name: "Step by step" }).querySelector("[aria-current=step]");
    beforeEach(() => {
      answers["command/security_incident"] = () => drawn;
    });

    it("says every step, and folds what the diagram already tells", async () => {
      await open();
      expect(steps()).toHaveLength(5);
      expect(steps()[1]).toHaveTextContent("Not on camera");
      expect(steps()[3]).toHaveTextContent("Runs about");
      expect(steps()[3]).toHaveTextContent("Lawn, Dog");
      expect(within(screen.getByRole("list", { name: "Who" })).getByText("Person in a coat")).toBeInTheDocument();
      expect(document.querySelector(".portrait img")).toHaveAttribute("src", "/files/1000-ab/close-1.jpg");
      expect(screen.getByText("What the cameras recorded").closest("details")).not.toHaveAttribute("open");
      const trust = within(screen.getByRole("region", { name: "Who wrote this" }));
      expect(trust.getByText("Second")).toBeInTheDocument();
      expect(trust.getByText("Added the dog.")).toBeInTheDocument();
    });

    it("moves the viewer with a step, and follows the viewer", async () => {
      await open();
      expect(now()).toHaveTextContent("Walks in");
      press(/^Waits outside|Waits outside/);
      expect(viewer().getByRole("img")).toHaveAttribute("alt", expect.stringMatching(/^Picture 1,/));
      expect(now()).toHaveTextContent("Waits outside");
      press(/Gate opens/);
      expect(moment()).toHaveTextContent(exactClock(started + 5));
      expect(now()).toHaveTextContent("Gate opens");
      press(/Runs about/);
      expect(moment()).toHaveTextContent(exactClock(started + 90));
      expect(now()).toHaveTextContent("Runs about");
      fireEvent.click(document.querySelector('.stop[data-step="4"]')!);
      expect(now()).toHaveTextContent("Opens the garage");
      expect(document.querySelector(".stop.is-here")).toHaveAttribute("data-step", "4");
      fireEvent.keyDown(document.body, { key: "ArrowLeft" });
      expect(now()).toHaveTextContent("Runs about");
    });

    it("walks through it, until the end or something else is chosen", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await open();
      press("Walk through it");
      expect(now()).toHaveTextContent("Waits outside");
      expect(document.querySelectorAll(".stop.is-later")).toHaveLength(4);
      await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
      expect(now()).toHaveTextContent("Gate opens");
      expect(screen.getByText("Step 2. Gate opens")).toBeInTheDocument();
      for (let step = 2; step < 5; step += 1) await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
      expect(now()).toHaveTextContent("Opens the garage");
      expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
      expect(screen.getByRole("heading", { name: "How it happened: Step 5 of 5" })).toBeInTheDocument();
      press("Go on");
      expect(now()).toHaveTextContent("Waits outside");
      fireEvent.keyDown(document.body, { key: "ArrowRight" });
      expect(screen.getByRole("button", { name: "Walk through it" })).toBeInTheDocument();
      press("Walk through it");
      press("Stop");
      expect(document.querySelector(".is-later")).toBeNull();
    });

    it("lets the walk be paused and stepped by hand", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await open();
      press("Walk through it");
      press("Pause");
      await act(() => vi.advanceTimersByTimeAsync(2 * STEP_MS));
      expect(now()).toHaveTextContent("Waits outside");
      press("Step before");
      expect(screen.getByRole("heading", { name: "How it happened: Step 1 of 5" })).toBeInTheDocument();
      press("Step after");
      press("Step after");
      press("Step before");
      expect(now()).toHaveTextContent("Gate opens");
      press("Go on");
      await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
      expect(screen.getByRole("heading", { name: "How it happened: Step 3 of 5" })).toBeInTheDocument();
      press("Stop");
      expect(screen.getByRole("button", { name: "Walk through it" })).toHaveFocus();
      press(/Gate opens/);
      expect(screen.getByRole("heading", { name: "How it happened" })).toBeInTheDocument();
    });

    it("starts the walk from the first screen of a phone, also from the timeline", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.startsWith("(max-width"), addEventListener() {}, removeEventListener() {} }));
      const moved = vi.fn();
      Element.prototype.scrollBy = moved as never;
      const box = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        return new DOMRect(0, this.matches(".today") ? 0 : this.closest(".diagram") ? 2000 : 700, 300, 50);
      });
      await open();
      fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
      press("How it happened");
      expect(screen.getByRole("tab", { name: "Report" })).toHaveAttribute("aria-selected", "true");
      expect(now()).toHaveTextContent("Waits outside");
      expect(screen.getByRole("button", { name: "Pause" })).toHaveFocus();
      expect(moved).toHaveBeenCalledWith(expect.objectContaining({ top: 2000 + 50 + 16 - 700 }));
      fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
      fireEvent.click(screen.getByRole("tab", { name: "Report" }));
      expect(screen.getByRole("button", { name: "Walk through it" })).toBeInTheDocument();
      box.mockRestore();
    });

    it("tells in the full picture what the step says", async () => {
      await open();
      press("Full screen");
      expect(screen.getByRole("dialog", { name: "Picture" })).toHaveTextContent("Walks in");
    });

    it("says when the check found nothing, and draws a single step", async () => {
      answers["command/security_incident"] = () => ({ ...drawn, report: { ...drawn.report, corrected: "", diagram: { ...diagram, steps: diagram.steps.slice(0, 1) } } });
      await open();
      expect(screen.getByText("Found nothing to correct.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Walk through it" })).not.toBeInTheDocument();
      expect(screen.queryByText("Worked out, not on camera")).not.toBeInTheDocument();
    });
  });

  it("deletes only after asking", async () => {
    answers["command/delete_security_report"] = () => null;
    await open();
    press("More");
    press("Delete");
    press("Keep it");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.map(({ path }) => path)).not.toContain("command/delete_security_report");
    press("More");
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
    press("More");
    press("Delete");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    await act(async () => {
      finish();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(window.location.pathname).toBe("/settings");
  });

  it("tells an admin what the AI cost, or says nothing when Ruru cannot", async () => {
    answers["command/incident_cost"] = () => ({ recorded: true, cost: 0.0312, tokens: 21_000, atLeast: false, questions: 2 });
    await open();
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(await screen.findByText("AI cost: about $0.03, 21K tokens")).toBeInTheDocument();
    expect(calls.find(({ path }) => path === "command/incident_cost")?.body).toEqual({ id: "1000-ab" });
    fireEvent.click(screen.getByRole("tab", { name: "Report" }));
    answers["command/incident_cost"] = () => new Failure(422, "That incident is no longer here.");
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    await waitFor(() => expect(calls.filter(({ path }) => path === "command/incident_cost")).toHaveLength(2));
    expect(screen.queryByText(/AI cost/)).not.toBeInTheDocument();
  });

  it("says when it is no longer there", async () => {
    answers["command/security_incident"] = () => new Failure(422, "That incident is no longer here.");
    window.history.replaceState(null, "", "/incidents/1-a");
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("That incident is no longer here.");
  });
});
