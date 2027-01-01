import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentDetail } from "../../app/api";
import { resetBridge } from "../../app/bridge";
import { exactClock } from "../../app/times";
import { footage, incidentDetail } from "../../test/incidents";
import BrowserApp from "../BrowserApp";
import { SETTLED_MS } from "../details";
import { startLayout } from "../layout";
import { LIVE_MS } from "../useLive";
import { PLAY_MS } from "./place";


const now = Math.floor(Date.now() / 1000);
const picture = (at: number, camera = "gate") => ({ token: `${camera}-${at}`, camera, at });
const taken = (from: number, count: number, camera?: string) => Array.from({ length: count }, (_, index) => picture(from + index * 10, camera));
const incident = (id: string, title: string, started: number, more: Partial<IncidentDetail> = {}) => {
  const pictures = more.pictures ?? [];
  return incidentDetail({ id, title, started, ended: started + 60, picture: pictures[0]?.token ?? null, moments: pictures.map(({ at, camera }) => ({ at, camera })), cameras: [...new Set(pictures.map(({ camera }) => camera))], ...more });
};
const gate = incident("a1", "Person at the gate", now - 600, {
  threat: "medium",
  pictures: [...taken(now - 600, 2), picture(now - 560, "yard")],
  events: [
    { at: now - 602, until: null, camera: "", what: "Request: Gate beam" },
    { at: now - 600, until: now - 585, camera: "gate", what: "Person" },
    { at: now - 562, until: now - 550, camera: "yard", what: "Dog" },
  ],
});
const cat = incident("b2", "Cat on the wall", now - 9000, { pictures: taken(now - 9000, 40) });
const empty = incident("c3", "Alarm without pictures", now - 9000, { threat: null, summary: "", startedBy: { kind: "alarm", camera: null, mode: "away", sensors: [{ name: "Gate beam", at: now - 9000 }] } });
const sole = incident("d4", "Car outside", now - 400_000, { pictures: [picture(now - 400_000, "street")] });
const going = incident("e5", "Someone outside", now - 30, { ended: null, pictures: taken(now - 30, 2, "street") });

let incidents: IncidentDetail[];
let calls: string[];
let clip: () => Response;
let pictures: () => Response;
let access: string;
let made: () => Response;
let editing: () => Response | Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  incidents = [gate, cat, empty, sole];
  calls = [];
  access = "incidents";
  clip = () => new Response(null, { status: 206 });
  pictures = () => new Response("x");
  vi.stubGlobal("createImageBitmap", async (_: unknown, options?: { resizeWidth: number }) => ({ width: options?.resizeWidth ?? 1280, height: 720, close: () => {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy({}, { get: () => () => ({ width: 40, addColorStop: () => {} }), set: () => true }) as never);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    fireEvent.play(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    fireEvent.pause(this);
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    calls.push(path);
    if (path.includes("clip-") || path.includes("footage-")) return clip();
    if (path.startsWith("/files/")) return pictures();
    const { id } = JSON.parse((init.body as string) || "{}") as { id?: string };
    if (path === "session") return new Response(JSON.stringify({ name: "Sam", access }));
    if (path.endsWith("security_incidents")) return new Response(JSON.stringify(incidents));
    if (path.endsWith("make_incident_video")) return made();
    if (path.endsWith("edit_incident_video")) return editing();
    if (path.endsWith("get_settings")) return new Response(JSON.stringify({ frigateUrl: null }));
    if (path.endsWith("app_info")) return new Response(JSON.stringify({ name: "Ruru", version: "1.2.3", securityAgent: true }));
    const found = incidents.find((one) => one.id === id);
    return found ? new Response(JSON.stringify(found)) : new Response("This incident is no longer there.", { status: 422 });
  });
  window.history.replaceState(null, "", "/incidents");
});
afterEach(() => {
  resetBridge();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const pass = (time: number) => act(() => vi.advanceTimersByTimeAsync(time));
const key = (name: string) => fireEvent.keyDown(document.body, { key: name });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const playback = () => within(screen.getByRole("group", { name: "Playback" }));
const track = () => screen.getByRole("slider", { name: "Moment" });
const handle = () => screen.getByRole("slider", { name: "Time" });
const stage = () => document.querySelector<HTMLElement>(".stage")!;
const canvas = () => document.querySelector<HTMLCanvasElement>(".stage-picture")!;
const width = (element: Element, size = 1000) => vi.spyOn(element, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: size, height: size, right: size, bottom: size } as DOMRect);

async function showReport() {
  act(() => window.history.pushState(null, "", "/incidents/a1/report"));
  act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
  await pass(100);
}

const played = new Map<HTMLMediaElement, { from: number; since: number | null }>();
let unready: string[] = [];
const at = (element: HTMLMediaElement) => {
  const { from, since } = played.get(element) ?? { from: 0, since: null };
  return from + (since === null ? 0 : ((performance.now() - since) / 1000) * element.playbackRate);
};

function playVideos(duration: number) {
  played.clear();
  unready = [];
  const set = (name: string, get: (element: HTMLMediaElement) => unknown, put?: (element: HTMLMediaElement, to: number) => void) =>
    vi.spyOn(HTMLMediaElement.prototype, name as "currentTime", "get").mockImplementation(function (this: HTMLMediaElement) {
      return get(this) as number;
    }) && put && vi.spyOn(HTMLMediaElement.prototype, name as "currentTime", "set").mockImplementation(function (this: HTMLMediaElement, to: number) {
      put(this, to);
    });
  set("duration", () => duration);
  set("seeking", () => false);
  set("readyState", (element) => (unready.some((camera) => element.getAttribute("aria-label")?.endsWith(` from ${camera}`)) ? 1 : 4));
  set("paused", (element) => (played.get(element)?.since ?? null) === null);
  set("currentTime", at, (element, to) => played.set(element, { from: to, since: played.get(element)?.since == null ? null : performance.now() }));
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(async function (this: HTMLMediaElement) {
    played.set(this, { from: at(this), since: performance.now() });
  });
  vi.mocked(HTMLMediaElement.prototype.pause).mockImplementation(function (this: HTMLMediaElement) {
    played.set(this, { from: at(this), since: null });
  });
}

async function open(path = "/incidents/a1", title = "Person at the gate") {
  window.history.replaceState(null, "", path);
  render(<BrowserApp />);
  await screen.findByRole("heading", { level: 1, name: title });
  await pass(400);
}

describe("the page on another screen", () => {
  const turn = (width: number, height: number) =>
    act(() => {
      [window.innerWidth, window.innerHeight] = [width, height];
      window.dispatchEvent(new Event("resize"));
    });
  let stop: () => void;
  beforeEach(() => {
    stop = startLayout();
  });
  afterEach(() => {
    turn(1024, 768);
    stop();
  });

  it("puts the title, the cameras and the details in one column where there is height for it", async () => {
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(1000);
    turn(744, 1060);
    await open();
    const details = () => within(screen.getByRole("complementary", { name: "Details" }));
    expect(details().getByRole("heading", { level: 1 })).toHaveTextContent("Person at the gate");
    expect(details().getByRole("group", { name: "Camera" })).toBeInTheDocument();
    expect(details().getByRole("region", { name: "What the AI thinks" })).toBeInTheDocument();
    height.mockReturnValue(400);
    turn(954, 760);
    expect(details().queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(screen.getAllByRole("group", { name: "Camera" })).toHaveLength(1);
  });

  describe("with drawers", () => {
    const touch = (on: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} }));
    beforeEach(() => touch(true));
    afterEach(() => touch(false));
    const details = () => document.querySelector(".details")!;
    const drag = async (from: Element, x: number, to: number) => {
      const point = (target: Element | Window, name: string, clientX: number, time: number) => {
        const event = new MouseEvent(name, { bubbles: true, cancelable: true, button: 0, clientX });
        Object.defineProperties(event, { pointerId: { value: 1 }, timeStamp: { value: time } });
        fireEvent(target, event);
      };
      point(from, "pointerdown", x, 1);
      point(window, "pointermove", (x + to) / 2, 400);
      point(window, "pointermove", to, 800);
      point(window, "pointerup", to, 1000);
      await pass(1);
    };

    it("pulls the details in from the right and pushes them back", async () => {
      turn(750, 685);
      await open();
      const words = document.querySelector(".title-words")!;
      await drag(words, 400, 390);
      expect(details()).not.toHaveClass("is-open");
      await drag(words, 400, 250);
      expect(details()).toHaveClass("is-open");
      await drag(details(), 400, 420);
      expect(details()).toHaveClass("is-open");
      await drag(details(), 400, 600);
      expect(details()).not.toHaveClass("is-open");
    });

    it("opens the details with a tap on the title, and keeps them for the next incident", async () => {
      turn(750, 685);
      await open();
      fireEvent.click(document.querySelector(".title-words")!);
      expect(details()).toHaveClass("is-open");
      press("Older incident");
      await pass(400);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Cat on the wall");
      expect(details()).toHaveClass("is-open");
      fireEvent.click(document.querySelector(".scene-outside")!);
      expect(details()).not.toHaveClass("is-open");
    });

    it("closes the details to show the clip chosen in them", async () => {
      turn(750, 685);
      await open();
      press("Details");
      fireEvent.click(within(details() as HTMLElement).getAllByRole("button", { name: /^Play the clip/ })[0]);
      await pass(400);
      expect(details()).not.toHaveClass("is-open");
      expect(document.querySelector(".stage .clip")).toBeInTheDocument();
    });

    it.each([["an open Fold", 750, 685], ["a phone", 360, 683]])("keeps the timeline in a drawer on %s", async (_, width, height) => {
      turn(width, height);
      await open();
      const timeline = () => document.querySelector(".timeline")!;
      expect(timeline()).toHaveAttribute("inert");
      await drag(document.querySelector(".title-words")!, 100, 260);
      expect(timeline()).not.toHaveAttribute("inert");
      await drag(document.querySelector(".timeline-scroll")!, 260, 100);
      expect(timeline()).toHaveAttribute("inert");
      press("Timeline");
      fireEvent.click(document.querySelector('.timeline-card[data-id="b2"]')!);
      await pass(400);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Cat on the wall");
      expect(timeline()).toHaveAttribute("inert");
      press("Timeline");
      press("Details");
      expect(timeline()).toHaveAttribute("inert");
      expect(details()).toHaveClass("is-open");
      press("Timeline");
      expect(details()).not.toHaveClass("is-open");
    });

    it("remembers how wide each drawer was made", async () => {
      turn(750, 685);
      await open();
      press("Timeline");
      const scene = document.querySelector<HTMLElement>(".scene")!;
      vi.spyOn(scene, "clientWidth", "get").mockReturnValue(1000);
      const share = (drawer: string) => scene.style.getPropertyValue(`--${drawer}-share`);
      expect(share("timeline")).toBe("70.00%");
      const grip = screen.getByRole("separator", { name: "Width of the timeline" });
      fireEvent.keyDown(grip, { key: "ArrowLeft" });
      expect(share("timeline")).toBe("65.00%");
      expect(window.localStorage.getItem("ruru.timeline.share")).toBe("0.6500");
      press("Details");
      expect(share("details")).toBe("70.00%");
      fireEvent.doubleClick(grip);
      expect(share("timeline")).toBe("70.00%");
      expect(window.localStorage.getItem("ruru.timeline.share")).toBeNull();
    });
  });

  it("keeps the menu beside the answers only on a computer", async () => {
    await open();
    const title = within(document.querySelector<HTMLElement>(".title")!);
    expect(title.getByRole("button", { name: "More" })).toBeInTheDocument();
    turn(390, 844);
    expect(title.queryByRole("button", { name: "More" })).not.toBeInTheDocument();
    expect(title.getByRole("button", { name: "Details" })).toBeInTheDocument();
  });

  it("shortens a day that does not fit, and never cuts it", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.matches(".timeline-top h2") ? 70 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return (this.textContent ?? "").length * 10;
    });
    const day = Date.UTC(2023, 11, 20, 12) / 1000;
    incidents = [incident("f6", "Car at the gate", day, { pictures: [picture(day)] })];
    await open("/incidents/f6", "Car at the gate");
    const heading = document.querySelector(".timeline-top h2")!;
    expect(heading.textContent).toBe("20 Dec 2023");
  });
});

describe("the picture and its moments", () => {
  it("shows the picture, says where and when it is from, and never a wrong one", async () => {
    await open();
    expect(screen.getByRole("img", { name: `Gate at ${exactClock(now - 600)}` })).toBe(canvas());
    expect(canvas().dataset).toMatchObject({ wanted: `a1/gate-${now - 600}`, shown: `a1/gate-${now - 600}`, sharp: "true" });
    press("Later picture");
    expect(track()).toHaveAttribute("aria-valuenow", "2");
    expect(playback().getByText("2 / 3")).toBeInTheDocument();
    press("Later picture");
    expect(screen.getByRole("button", { name: "Later picture" })).toBeDisabled();
    expect(screen.getByRole("img", { name: `Yard at ${exactClock(now - 560)}` })).toBeInTheDocument();
    press("Earlier picture");
    expect(track()).toHaveAttribute("aria-valuetext", `${exactClock(now - 590)}, Gate`);
  });

  it("says when a picture is not there any more", async () => {
    pictures = () => new Response("", { status: 404 });
    await open();
    expect(screen.getByText("This picture can’t be shown")).toBeInTheDocument();
  });

  it("holds without any picture, and does not call it safe", async () => {
    await open("/incidents/c3", "Alarm without pictures");
    expect(screen.getByText("No picture saved")).toBeInTheDocument();
    expect(playback().getByRole("button", { name: "Play" })).toBeDisabled();
    expect(track()).toHaveAttribute("aria-valuetext", "No pictures");
    expect(screen.queryByText("No threat")).not.toBeInTheDocument();
    expect(screen.getByText("The AI has not looked at this incident.")).toBeInTheDocument();
  });

  it("goes where the track is pressed and dragged", async () => {
    await open("/incidents/b2", "Cat on the wall");
    width(track());
    fireEvent.pointerDown(track(), { pointerId: 1, button: 2, clientX: 900 });
    expect(track()).toHaveAttribute("aria-valuenow", "1");
    fireEvent.pointerDown(track(), { pointerId: 1, button: 0, clientX: 500 });
    const middle = Number(track().getAttribute("aria-valuenow"));
    expect(middle).toBeGreaterThan(15);
    expect(middle).toBeLessThan(25);
    fireEvent.pointerMove(track(), { pointerId: 1, clientX: 999 });
    expect(track()).toHaveAttribute("aria-valuenow", "40");
    fireEvent.pointerUp(track(), { pointerId: 1 });
    fireEvent.pointerMove(track(), { pointerId: 1, clientX: 0 });
    expect(track()).toHaveAttribute("aria-valuenow", "40");
  });

  it("chooses a camera, and says when it has no picture", async () => {
    await open();
    const cameras = within(screen.getByRole("group", { name: "Camera" }));
    fireEvent.click(cameras.getByRole("button", { name: "Yard" }));
    expect(cameras.getByRole("button", { name: "Yard" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("combobox", { name: "Camera" }), { target: { value: "gate" } });
    expect(cameras.getByRole("button", { name: "Gate" })).toHaveAttribute("aria-pressed", "true");
  });

  it("marks a camera whose name is cut by the edge", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const right = this.matches(".cameras button:last-child .name") ? 140 : 100;
      return { left: 0, top: 0, width: right, height: 20, right, bottom: 20 } as DOMRect;
    });
    await open();
    const cameras = within(screen.getByRole("group", { name: "Camera" })).getAllByRole("button");
    expect(cameras.map((camera) => camera.classList.contains("is-cut"))).toEqual([false, true]);
  });

  it("pauses the pictures under an open report", async () => {
    await open();
    key(" ");
    const moment = track();
    await showReport();
    await pass(PLAY_MS * 2);
    expect(moment).toHaveAttribute("aria-valuenow", "1");
  });

  it("plays on by itself, and pauses", async () => {
    await open();
    key(" ");
    expect(playback().getByRole("button", { name: "Pause" })).toBeInTheDocument();
    await pass(PLAY_MS + 50);
    expect(track()).toHaveAttribute("aria-valuenow", "2");
    press("Pause");
    await pass(PLAY_MS * 2);
    expect(track()).toHaveAttribute("aria-valuenow", "2");
  });
});

describe("hands on the picture", () => {
  const touch = (kind: "Down" | "Move" | "Up", pointerId: number, clientX: number, clientY = 300) => fireEvent[`pointer${kind}`](stage(), { pointerId, clientX, clientY, button: 0, pointerType: "touch" });
  const scaled = () => canvas().style.transform;
  const at = () => track().getAttribute("aria-valuenow");
  beforeEach(async () => {
    await open("/incidents/b2", "Cat on the wall");
    width(stage());
    Object.defineProperties(stage(), { clientWidth: { value: 1000 }, clientHeight: { value: 560 } });
  });

  it("moves with a swipe and back again, but not from the edge of the screen", () => {
    touch("Down", 1, 500);
    touch("Move", 1, 435);
    expect(at()).toBe("2");
    touch("Move", 1, 370);
    expect(at()).toBe("3");
    touch("Move", 1, 445);
    expect(at()).toBe("2");
    touch("Up", 1, 445);
    touch("Down", 1, 10);
    touch("Move", 1, 300);
    expect(at()).toBe("2");
  });

  it("goes on into the next incident with a swipe", async () => {
    touch("Down", 1, 500);
    touch("Move", 1, 565);
    await screen.findByRole("heading", { level: 1, name: /Alarm without pictures|Car outside/ });
  });

  it("does not count the end of a pan, pinch or swipe as the first tap of a double tap", () => {
    const tap = (x: number) => {
      touch("Down", 1, x);
      touch("Up", 1, x);
    };
    touch("Down", 1, 500);
    touch("Move", 1, 435);
    touch("Up", 1, 435);
    tap(435);
    expect(scaled()).toBe("");

    touch("Down", 1, 400);
    touch("Down", 2, 500);
    touch("Move", 2, 600);
    touch("Up", 2, 600);
    touch("Up", 1, 400);
    tap(400);
    expect(scaled()).toContain("scale(2)");

    touch("Down", 1, 500);
    touch("Move", 1, 350);
    touch("Up", 1, 350);
    tap(350);
    expect(scaled()).toContain("scale(2)");
    tap(350);
    expect(scaled()).toBe("");
  });

  it("zooms with a double tap or two fingers, and moves the zoomed picture", () => {
    for (const x of [500, 502]) {
      touch("Down", 1, x);
      touch("Up", 1, x);
    }
    fireEvent.doubleClick(stage(), { clientX: 500, clientY: 300 });
    expect(scaled()).toContain("scale(2.5)");
    touch("Down", 1, 500);
    touch("Move", 1, 400);
    expect(at()).toBe("1");
    expect(scaled()).toContain("translate(-1");
    touch("Up", 1, 400);
    key("0");
    expect(scaled()).toBe("");
    touch("Down", 1, 400);
    touch("Down", 2, 500);
    touch("Move", 2, 600);
    expect(scaled()).toContain("scale(2)");
    touch("Up", 2, 600);
    touch("Up", 1, 400);
    expect(at()).toBe("1");
  });

  it("zooms with the keyboard, a double click and the wheel with Ctrl", () => {
    key("+");
    expect(scaled()).toContain("scale(1.6");
    key("-");
    expect(scaled()).toBe("");
    fireEvent.pointerDown(stage(), { pointerId: 1, button: 0, pointerType: "mouse", clientX: 500 });
    fireEvent.pointerUp(stage(), { pointerId: 1, pointerType: "mouse" });
    fireEvent.doubleClick(stage(), { clientX: 500, clientY: 280 });
    expect(scaled()).toContain("scale(2.5)");
    fireEvent.doubleClick(stage());
    expect(scaled()).toBe("");
    fireEvent.wheel(stage(), { deltaY: -50, ctrlKey: true });
    expect(scaled()).toContain("scale(1.6");
  });

  it("moves with the wheel", () => {
    fireEvent.wheel(stage(), { deltaY: 30 });
    expect(at()).toBe("1");
    fireEvent.wheel(stage(), { deltaY: 30 });
    expect(at()).toBe("2");
    fireEvent.wheel(stage(), { deltaX: -60, deltaY: 0 });
    expect(at()).toBe("1");
  });

  it("fills the screen and leaves it", () => {
    const full = vi.fn(async () => {});
    stage().requestFullscreen = full;
    press("Full screen");
    expect(full).toHaveBeenCalled();
    document.exitFullscreen = vi.fn(async () => {});
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: stage() });
    key("f");
    expect(document.exitFullscreen).toHaveBeenCalled();
    Reflect.deleteProperty(document, "fullscreenElement");
  });
});

describe("the timeline", () => {
  const cards = () => [...document.querySelectorAll<HTMLElement>(".timeline-card")];

  it("lists every incident with its day and time, also those of the same second", async () => {
    await open();
    expect(cards()).toHaveLength(4);
    expect(cards()[0]).toHaveAttribute("aria-current", "true");
    expect(cards().map((card) => card.tabIndex)).toEqual([0, -1, -1, -1]);
    fireEvent.click(screen.getByRole("button", { name: /Alarm without pictures/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Alarm without pictures" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Cat on the wall/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Cat on the wall" })).toBeInTheDocument();
  });

  it("goes up and down, to both ends, and on past the last picture", async () => {
    await open();
    cards()[0].focus();
    key("ArrowDown");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Cat on the wall");
    expect(cards()[1]).toHaveFocus();
    key("End");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Car outside");
    expect(playback().getByRole("button", { name: "Older incident" })).toBeDisabled();
    key("Home");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Person at the gate");
    key("ArrowLeft");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Cat on the wall");
    key("ArrowUp");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Person at the gate");
    press("Older incident");
    press("Newer incident");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Person at the gate");
  });

  it("follows the handle, the ruler and the scroll", async () => {
    await open();
    const view = document.querySelector(".timeline-view")!;
    width(view, 400);
    expect(handle()).toHaveAttribute("aria-valuetext", expect.stringContaining("Person at the gate"));
    const start = Number(/, (-?[\d.]+)px, 0\)/.exec(document.querySelector<HTMLElement>(".timeline-playhead")!.style.transform)?.[1]);
    fireEvent.pointerDown(handle(), { pointerId: 1, button: 0, clientY: start });
    fireEvent.pointerMove(handle(), { pointerId: 1, clientY: start + 2 });
    fireEvent.pointerMove(handle(), { pointerId: 2, clientY: 390 });
    for (let y = start + 10; y < 380; y += 10) {
      fireEvent.pointerMove(handle(), { pointerId: 1, clientY: y });
      await pass(20);
    }
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    await pass(1500);
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("Person at the gate");
    const ruler = document.querySelector<HTMLElement>(".timeline-ruler")!;
    fireEvent.pointerDown(ruler, { pointerId: 3, button: 0, clientY: 12 });
    fireEvent.pointerUp(ruler, { pointerId: 3 });
    fireEvent.pointerDown(ruler, { pointerId: 4, button: 2, clientY: 390 });
    await pass(1500);
    const scroller = document.querySelector<HTMLElement>(".timeline-scroll")!;
    fireEvent.wheel(scroller, { deltaY: 100 });
    fireEvent.scroll(scroller, { target: { scrollTop: 5000 } });
    await pass(1500);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Car outside");
    fireEvent.touchStart(scroller);
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } });
    fireEvent.touchEnd(scroller, { touches: [] });
    await pass(1500);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Person at the gate");
    expect(calls.filter((call) => call === "session")).toHaveLength(1);
  });

  it("turns with the wheel also over the ruler and the play head", async () => {
    await open();
    const scroller = document.querySelector<HTMLElement>(".timeline-scroll")!;
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy;
    fireEvent.wheel(document.querySelector(".timeline-ruler")!, { deltaY: 60 });
    fireEvent.wheel(handle(), { deltaY: 40 });
    expect(scrollBy.mock.calls.map(([{ top }]) => top)).toEqual([60, 40]);
  });

  it("leaves an open report alone when the wheel turns over it", async () => {
    await open("/incidents/a1/report");
    const scrollBy = vi.fn();
    document.querySelector<HTMLElement>(".timeline-scroll")!.scrollBy = scrollBy;
    expect(fireEvent.wheel(document.querySelector(".timeline-ruler")!, { deltaY: 60 })).toBe(false);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("ignores stage zoom and full screen shortcuts while reading a report", async () => {
    await open("/incidents/a1/report");
    const full = vi.fn(async () => {});
    const box = document.querySelector<HTMLElement>(".stage")!;
    box.requestFullscreen = full;
    key("f");
    key("+");
    key("=");
    expect(full).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLElement>(".stage-picture")!.style.transform).toBe("");
  });

  it("shows only alarms, and says when there is nothing to check", async () => {
    incidents = [{ ...gate, threat: "none" }, cat, empty];
    await open();
    fireEvent.click(screen.getByText("Alarm", { selector: ".segments *" }));
    await pass(200);
    expect(cards()).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Alarm without pictures");
    fireEvent.click(screen.getByText("All", { selector: ".segments *" }));
    await pass(200);
    expect(cards()).toHaveLength(3);
    press("Show as grid");
    expect(window.location.pathname).toBe("/incidents/all");
  });

  it("follows one that goes on, but never pulls away from an old one", async () => {
    incidents = [going, ...incidents];
    await open("/incidents/e5", "Someone outside");
    expect(track()).toHaveAttribute("aria-valuenow", "2");
    const more = { ...going, pictures: taken(now - 30, 3, "street"), moments: taken(now - 30, 3, "street") };
    incidents = [more, ...incidents.slice(1)];
    await pass(LIVE_MS + 500);
    expect(track()).toHaveAttribute("aria-valuenow", "3");
    press("Earlier picture");
    press("Go to now");
    expect(track()).toHaveAttribute("aria-valuenow", "3");
    fireEvent.click(screen.getByRole("button", { name: /Cat on the wall/ }));
    await pass(400);
    press("Later picture");
    incidents = [incident("f6", "Dog at the gate", now - 5, { ended: null, pictures: taken(now - 5, 1) }), ...incidents];
    await pass(LIVE_MS + 500);
    expect(cards()).toHaveLength(6);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Cat on the wall");
    expect(track()).toHaveAttribute("aria-valuenow", "2");
  });

  it("says what Ruru is doing on the card and below the picture, until it is done", async () => {
    incidents = [{ ...gate, doing: { what: "checking", since: now - 5, pictures: 3 } }, cat];
    await open();
    const glance = () => document.querySelector(".glance");
    expect(cards()[0]).toHaveTextContent("Checking the report");
    expect(cards()[1]).not.toHaveTextContent("Checking the report");
    expect(glance()).toHaveTextContent("Checking the report");
    incidents = [gate, cat];
    await pass(LIVE_MS + 500);
    expect(cards()[0]).not.toHaveTextContent("Checking the report");
    expect(glance()).not.toHaveTextContent("Checking the report");
  });

  it("opens the details and all pictures, and closes them again", async () => {
    await open();
    key("d");
    press("3 pictures");
    const all = within(screen.getByRole("group", { name: "All pictures" }));
    expect(all.getAllByRole("button")).toHaveLength(4);
    fireEvent.click(all.getByRole("button", { name: `Yard ${exactClock(now - 560)}` }));
    expect(track()).toHaveAttribute("aria-valuenow", "3");
    key("Escape");
    expect(screen.queryByRole("group", { name: "All pictures" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Details", { selector: ".glance-more" }));
    expect(screen.getByRole("group", { name: "All pictures" })).toBeInTheDocument();
    press("Activity");
    expect(window.location.pathname).toBe("/activity/a1");
  });
});

describe("an alert link", () => {
  it("shows its one incident without the timeline", async () => {
    access = "incident";
    incidents = [gate];
    await open();
    expect(screen.queryByRole("region", { name: "Timeline" })).not.toBeInTheDocument();
    expect(playback().queryByRole("button", { name: "Older incident" })).not.toBeInTheDocument();
    key("ArrowRight");
    expect(track()).toHaveAttribute("aria-valuenow", "2");
  });
});

describe("a clip", () => {
  const video = (camera: string) => screen.findByLabelText<HTMLVideoElement>(`Clip from ${camera}`);
  const runs = (element: HTMLVideoElement, duration: number) => {
    let time = 0;
    Object.defineProperties(element, {
      duration: { value: duration },
      currentTime: { configurable: true, get: () => time, set: (to: number) => (time = to) },
      paused: { configurable: true, value: false },
    });
  };

  it("pauses a clip under an open report", async () => {
    await open();
    press("Watch the clip: Person");
    const element = await video("Gate");
    runs(element, 40);
    await showReport();
    expect(element.pause).toHaveBeenCalled();
    expect(element.autoplay).toBe(false);
  });

  it("plays on the picture, and can be paused, moved through and sped up", async () => {
    await open();
    press("Watch the clip: Person");
    const element = await video("Gate");
    expect(element).toHaveAttribute("src", expect.stringMatching(/^\/files\/a1\/clip-.*gate\.mp4$/));
    runs(element, 40);
    await pass(50);
    const time = screen.getByRole("slider", { name: "Time in the clip" });
    expect(time).toHaveAttribute("aria-valuemax", "40");
    key("ArrowRight");
    expect(element.currentTime).toBe(5);
    expect(track()).toHaveAttribute("aria-valuenow", "1");
    key("ArrowLeft");
    key("ArrowLeft");
    expect(element.currentTime).toBe(0);
    key("End");
    expect(element.currentTime).toBe(40);
    key("Home");
    width(time);
    fireEvent.pointerDown(time, { pointerId: 1, button: 0, clientX: 500 });
    expect(element.currentTime).toBe(20);
    press("Speed 1×");
    expect(element.playbackRate).toBe(2);
    press("Pause the clip");
    Object.defineProperty(element, "paused", { configurable: true, value: true });
    expect(screen.getByRole("button", { name: "Resume the clip" })).toBeInTheDocument();
    key(" ");
    expect(screen.getByRole("button", { name: "Pause the clip" })).toBeInTheDocument();
    key("Escape");
    expect(screen.queryByLabelText("Clip from Gate")).not.toBeInTheDocument();
  });

  it("stops at its end, or goes on to the next one when asked, past one that fails", async () => {
    await open();
    press("Watch the clip: Person");
    fireEvent.ended(await video("Gate"));
    expect(screen.getByLabelText("Clip from Gate")).toBeInTheDocument();
    press("Go on to the next clip");
    clip = () => new Response("Frigate has not saved this recording yet.", { status: 409 });
    fireEvent.ended(screen.getByLabelText("Clip from Gate"));
    expect(await screen.findByRole("alert")).toHaveTextContent("not saved this recording yet");
    press("Close the clip");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  describe("going on to the next one", () => {
    const events = ["gate", "yard", "street", "pool"].map((camera, index) => ({ at: now - 600 + index * 10, until: now - 595 + index * 10, camera, what: "Person" }));
    const asked = () => calls.filter((path) => path.includes("clip-")).map((path) => path.replace(/.*-(\w+)\.mp4$/, "$1"));
    const goThrough = async (more: Partial<IncidentDetail> = {}) => {
      incidents = [{ ...gate, events: [...events].reverse(), ...more }];
      await open();
      press(/^Person, Gate/);
      await video("Gate");
      press("Go on to the next clip");
    };

    it("goes from the first to the last by itself, and gets the next two while one plays", async () => {
      await goThrough();
      const first = await video("Gate");
      await pass(50);
      expect(asked()).toEqual(["gate", "yard", "street"]);
      fireEvent.ended(first);
      fireEvent.ended(await video("Yard"));
      await pass(50);
      expect(asked()).toContain("pool");
      await video("Street");
      press(/^Person, Yard/);
      fireEvent.ended(await video("Yard"));
      fireEvent.ended(await video("Street"));
      fireEvent.ended(await video("Pool"));
      expect(screen.getByLabelText("Clip from Pool")).toBeInTheDocument();
    });

    it("leaves one that has only just ended until its turn, as its end may not be saved yet", async () => {
      await goThrough({ events: events.slice(0, 2).map((event, index) => (index ? { ...event, until: now - 20 } : event)) });
      await video("Gate");
      await pass(50);
      expect(asked()).toEqual(["gate"]);
    });

    it("leaves an event that is still going on until its turn", async () => {
      await goThrough({ ended: null, events: events.slice(0, 2).map((event, index) => (index ? { ...event, until: null } : event)) });
      await video("Gate");
      await pass(50);
      expect(asked()).toEqual(["gate"]);
    });

    it("lets the last one be tried again when it fails", async () => {
      await goThrough({ events: events.slice(0, 2) });
      const first = await video("Gate");
      await pass(50);
      clip = () => new Response("Frigate has not saved this recording yet.", { status: 409 });
      fireEvent.ended(first);
      await screen.findByRole("alert");
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });
  });

  describe("in the list under the picture", () => {
    const list = () => within(screen.getByRole("region", { name: "Clips" }));

    it("is there for every event with a camera, without opening the details", async () => {
      await open();
      expect(list().getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([expect.stringMatching(/^Play all 2\sclips$/), `Person, Gate, ${exactClock(now - 600)}`, `Dog, Yard, ${exactClock(now - 562)}`]);
      fireEvent.click(list().getByRole("button", { name: /^Dog, Yard/ }));
      const clipVideo = await video("Yard");
      expect(clipVideo).toBeInTheDocument();
      fireEvent.doubleClick(clipVideo, { clientX: 500, clientY: 280 });
      expect(document.querySelector(".stage")).not.toHaveAttribute("data-zoomed");
      expect(list().getByRole("button", { name: /^Dog, Yard/ })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(list().getByRole("button", { name: /^Dog, Yard/ }));
      expect(screen.queryByLabelText("Clip from Yard")).not.toBeInTheDocument();
    });

    it("plays the only one there is, and says when there are none", async () => {
      incidents = [{ ...gate, events: gate.events.slice(0, 2) }, empty];
      await open();
      press("Play clip");
      expect(await video("Gate")).toBeInTheDocument();
      press("Stop");
      press("Older incident");
      await pass(400);
      expect(list().getByText("No clips")).toBeInTheDocument();
    });

    it("folds the pictures away while there are clips, and shows them when there are none", async () => {
      await open();
      press("Details");
      const pictures = () => within(screen.getByRole("group", { name: "All pictures" }));
      expect(pictures().getByRole("button", { name: "3 pictures" })).toHaveAttribute("aria-expanded", "false");
      expect(pictures().getAllByRole("button")).toHaveLength(1);
      press("Older incident");
      await pass(400);
      expect(screen.queryByRole("region", { name: "Clips" })).not.toBeInTheDocument();
      expect(pictures().getAllByRole("button")).toHaveLength(40);
    });
  });

  describe("when the incident is updated meanwhile", () => {
    const list = () => within(screen.getByRole("region", { name: "Clips" }));
    const pressed = () => list().queryAllByRole("button", { pressed: true }).flatMap((button) => button.getAttribute("aria-label")?.split(", ")[1] ?? []);
    const person = { at: now - 600, until: now - 580, camera: "gate", what: "Person" };
    const dog = { at: now - 560, until: now - 540, camera: "yard", what: "Dog" };
    const car = { at: now - 300, until: now - 290, camera: "street", what: "Car" };
    const request = { at: now - 250, until: null, camera: "", what: "Request: Gate beam" };
    const begin = async (events: IncidentDetail["events"]) => {
      incidents = [{ ...gate, ended: null, events }];
      await open();
    };
    const update = async (events: IncidentDetail["events"]) => {
      incidents = [{ ...gate, ended: null, events }];
      await pass(LIVE_MS + 100);
    };
    const what = () => document.querySelector(".clip-what")?.textContent;

    it("keeps its own name, and its place in the list", async () => {
      await begin([person, dog, car]);
      fireEvent.click(list().getByRole("button", { name: /^Dog, Yard/ }));
      const playing = await video("Yard");
      await update([request, person, { ...dog, what: "Alert: Dog" }, car]);
      expect(screen.getByLabelText("Clip from Yard")).toBe(playing);
      expect(what()).toBe("2 / 3 Alert: Dog, Yard");
      expect(pressed()).toEqual(["Yard"]);
      press("Go on to the next clip");
      fireEvent.ended(playing);
      expect(await video("Street")).toBeInTheDocument();
    });

    it("plays on when it was the first", async () => {
      await begin([person, dog]);
      fireEvent.click(list().getByRole("button", { name: /^Person, Gate/ }));
      const playing = await video("Gate");
      await update([request, person, dog]);
      expect(screen.getByLabelText("Clip from Gate")).toBe(playing);
    });

    it("plays on when the report joins its event to another, or leaves it out", async () => {
      await begin([person, dog, car]);
      fireEvent.click(list().getByRole("button", { name: /^Dog, Yard/ }));
      const playing = await video("Yard");
      await update([person, { ...dog, at: dog.at - 10, what: "Alert: Dog" }, car]);
      expect(screen.getByLabelText("Clip from Yard")).toBe(playing);
      expect(pressed()).toEqual(["Yard"]);
      await update([person, car]);
      expect(screen.getByLabelText("Clip from Yard")).toBe(playing);
      expect(what()).toBe("Dog, Yard");
      expect(pressed()).toEqual([]);
      press("Go on to the next clip");
      fireEvent.ended(playing);
      expect(await video("Street")).toBeInTheDocument();
    });

    it("goes to the clip chosen on the wall, also one that is new", async () => {
      playVideos(30);
      await begin([person, dog]);
      press(/^Play all/);
      await pass(100);
      await update([request, person, dog, car]);
      expect(pressed()).toEqual(["Gate"]);
      fireEvent.click(list().getByRole("button", { name: /^Dog, Yard/ }));
      await pass(100);
      expect(pressed()).toEqual(["Yard"]);
      expect(screen.getByLabelText("Clip from Yard").closest("[hidden]")).toBeNull();
      fireEvent.click(list().getByRole("button", { name: /^Car, Street/ }));
      await pass(300);
      expect(pressed()).toEqual(["Street"]);
      expect(screen.getByLabelText("Clip from Street").closest("[hidden]")).toBeNull();
    });

    it("plays the clip that was asked for in the details", async () => {
      await begin([person, dog]);
      press("Details");
      let answer = () => {};
      clip = () => new Promise<Response>((resolve) => (answer = () => resolve(new Response(null, { status: 206 })))) as unknown as Response;
      press(/^Play the clip from Yard/);
      await update([request, person, dog]);
      clip = () => new Response(null, { status: 206 });
      await act(async () => answer());
      expect(await video("Yard")).toBeInTheDocument();
    });
  });

  describe("with all of them on one wall", () => {
    const events = [
      { at: now - 600, until: now - 580, camera: "gate", what: "Person" },
      { at: now - 590, until: now - 570, camera: "yard", what: "Dog" },
      { at: now - 300, until: now - 290, camera: "street", what: "Car" },
    ];
    const time = () => Number(screen.getByRole("slider", { name: "Time in the clips" }).getAttribute("aria-valuenow"));
    const shown = () => screen.queryAllByLabelText(/^Clip from/).filter((element) => !element.closest("[hidden]")).map((element) => element.getAttribute("aria-label")?.replace("Clip from ", ""));
    const playAll = async (path?: string) => {
      incidents = [{ ...gate, events }];
      await open(path);
      press(/^Play all/);
      await pass(100);
    };

    beforeEach(() => playVideos(30));

    it("pauses all clips under an open report", async () => {
      await playAll();
      const first = await video("Gate");
      expect(first.paused).toBe(false);
      await showReport();
      expect(first.paused).toBe(true);
      key("f");
      expect(document.querySelector(".clipwall")).not.toHaveClass("is-over");
    });

    it("plays those of the same time side by side, skips the time between, and stops at the end", async () => {
      await playAll();
      expect(calls.filter((path) => path.includes("clip-"))).toHaveLength(3);
      expect(shown()).toEqual(["Gate"]);
      await pass(12_000);
      expect(shown()).toEqual(["Gate", "Yard"]);
      expect(at(screen.getByLabelText("Clip from Gate")) - at(screen.getByLabelText("Clip from Yard"))).toBeCloseTo(10, 0);
      await pass(20_000);
      expect(shown()).toEqual(["Yard"]);
      press("Speed 1×");
      press("Speed 2×");
      await pass(4000);
      expect(shown()).toEqual(["Street"]);
      await pass(6000);
      expect(time()).toBe(60);
      expect(screen.getByRole("button", { name: "Resume the clips" })).toBeInTheDocument();
      key(" ");
      await pass(100);
      expect(shown()).toEqual(["Gate"]);
      press("Stop");
      expect(shown()).toEqual([]);
    });

    it("shows which clips play in the list, and goes to the one chosen there", async () => {
      await playAll();
      const pressed = () => within(screen.getByRole("region", { name: "Clips" })).getAllByRole("button", { pressed: true }).map((button) => button.getAttribute("aria-label")?.split(",")[1].trim());
      expect(pressed()).toEqual([undefined, "Gate"]);
      press(/^Dog, Yard/);
      await pass(100);
      expect(pressed()).toEqual([undefined, "Gate", "Yard"]);
      expect(time()).toBe(10);
    });

    it("makes one camera larger, or the whole wall", async () => {
      await playAll();
      press(/^Dog, Yard/);
      await pass(100);
      press("Yard larger");
      expect(screen.getByRole("button", { name: "Yard larger" })).toHaveAttribute("aria-pressed", "true");
      press("Yard larger");
      expect(screen.getByRole("button", { name: "Yard larger" })).toHaveAttribute("aria-pressed", "false");
      const larger = () => screen.getByRole("button", { name: "Larger" });
      press("Details");
      fireEvent.click(larger());
      expect(larger()).toHaveAttribute("aria-pressed", "true");
      key("Escape");
      expect(larger()).toHaveAttribute("aria-pressed", "false");
      expect(document.querySelector(".scene")).toHaveClass("has-details");
      key("Escape");
      expect(screen.queryByRole("group", { name: "All clips" })).not.toBeInTheDocument();
    });

    it("waits for a slow camera, but not for ever", async () => {
      await playAll();
      unready = ["Yard"];
      await pass(20_000);
      expect(time()).toBe(10);
      await pass(10_000);
      expect(time()).toBeGreaterThan(13);
    });

    it("goes past a clip that fails, which can be tried again", async () => {
      let refused = true;
      clip = () => (refused && calls.at(-1)?.includes("gate") ? new Response("Frigate has not saved this recording yet.", { status: 409 }) : new Response(null, { status: 206 }));
      await playAll();
      expect(screen.getByRole("alert")).toHaveTextContent("not saved this recording yet");
      await pass(3000);
      expect(time()).toBeGreaterThanOrEqual(10);
      expect(shown()).toEqual(["Yard"]);
      refused = false;
      press("Try again");
      await pass(100);
      expect(shown()).toEqual(["Gate"]);
      expect(time()).toBe(0);
    });
  });

  it("goes past a clip that fails", async () => {
    await open();
    press("Watch the clip: Person");
    await video("Gate");
    press("Go on to the next clip");
    fireEvent.error(screen.getByLabelText("Clip from Gate"));
    expect(screen.getByRole("alert")).toHaveTextContent("can’t play the clip");
    await pass(2000);
    expect(await video("Yard")).toBeInTheDocument();
  });

  it("can be tried again when it is not saved yet, but not when it is gone", async () => {
    clip = () => new Response("Frigate has not saved this recording yet.", { status: 409 });
    await open();
    press("Watch the clip: Person");
    await screen.findByRole("alert");
    clip = () => new Response(null, { status: 206 });
    press("Try again");
    expect(await video("Gate")).toBeInTheDocument();
    press("Close the clip");
    clip = () => new Response("Frigate no longer has this recording.", { status: 410 });
    press("Watch the clip: Person");
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer has this recording");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("leaves for the sign-in when the browser is signed out", async () => {
    clip = () => new Response("Sign in first.", { status: 401 });
    await open();
    press("Watch the clip: Person");
    await waitFor(() => expect(screen.queryByRole("group", { name: "Playback" })).not.toBeInTheDocument());
  });

  it("goes away when another moment is chosen", async () => {
    await open();
    press("Watch the clip: Person");
    await video("Gate");
    press("Later picture");
    expect(screen.queryByLabelText("Clip from Gate")).not.toBeInTheDocument();
  });
});

describe("the footage", () => {
  const start = now - 605;
  const film = footage([["gate", start, start + 30], ["yard", start + 40, start + 60]], { triggers: [now - 600] });
  const filmed = { ...gate, footage: film };
  const videos = () => screen.queryAllByLabelText<HTMLVideoElement>(/^Footage from/).filter((element) => !element.closest("[hidden]"));
  const player = () => videos()[0];
  const shown = () => videos().map((element) => element.getAttribute("aria-label")?.replace("Footage from ", ""));
  const bar = () => screen.getByRole("slider", { name: "Time in the footage" });
  const time = () => Number(bar().getAttribute("aria-valuenow"));
  const isPlaying = () => screen.queryByRole("button", { name: "Pause the footage" }) !== null;

  beforeEach(() => {
    playVideos(500);
    incidents = [filmed, cat];
  });

  const watch = async () => {
    await open();
    fireEvent.loadedData(player());
  };
  const goTo = async (to: number) => {
    const length = Number(bar().getAttribute("aria-valuemax"));
    width(bar(), length * 10);
    fireEvent.pointerDown(bar(), { button: 0, clientX: to * 10, pointerId: 1 });
    await pass(50);
  };
  const grow = async (next: IncidentDetail) => {
    incidents = [next, cat];
    await pass(SETTLED_MS + 500);
  };
  const more = () => fireEvent.click(screen.getAllByRole("button", { name: "More" })[0]);
  const pick = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));

  it("plays first, as one video with one timeline", async () => {
    await watch();
    expect(player()).toHaveAttribute("src", "/files/a1/footage-1.mp4");
    expect(isPlaying()).toBe(true);
    expect(bar()).toHaveAttribute("aria-valuemax", "50");
    expect(screen.queryByRole("button", { name: "Later picture" })).not.toBeInTheDocument();
    await goTo(35);
    expect(shown()).toEqual(["Yard"]);
    expect(at(player())).toBeCloseTo(35, 0);
    expect(bar()).toHaveAttribute("aria-valuetext", expect.stringContaining(exactClock(start + 45)));
    const original = screen.getByRole("link", { name: "Original clip from Yard" });
    expect(original).toHaveAttribute("href", `/files/a1/clip-${start + 40}-${start + 60}-yard.mp4`);
    expect(track()).toHaveAttribute("aria-valuetext", `${exactClock(start + 45)}, Yard`);
    expect(document.querySelectorAll(".playbar-track b")).toHaveLength(2);
  });

  it("shows cameras that saw the same moment side by side, on one clock", async () => {
    incidents = [{ ...filmed, footage: footage([["gate", start, start + 60], ["yard", start + 10, start + 30]]) }, cat];
    await watch();
    vi.setTimerTickMode("manual");
    expect(bar()).toHaveAttribute("aria-valuemax", "60");
    expect(shown()).toEqual(["Gate"]);
    for (let half = 0; half < 24; half += 1) await pass(500);
    expect(shown()).toEqual(["Gate", "Yard"]);
    const [first, second] = videos();
    expect(at(second) - at(first), "the yard is 50 seconds further in the file").toBeCloseTo(50, 0);
    expect(document.querySelector(".clip-what")).toHaveTextContent("2 cameras");
    expect(screen.queryByRole("link", { name: /^Original/ })).not.toBeInTheDocument();
    press("Yard larger");
    expect(screen.getByRole("button", { name: "Yard larger" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: "Original clip from Yard" })).toBeInTheDocument();
    const cameras = within(screen.getByRole("group", { name: "Camera" }));
    const before = time();
    expect(before).toBeGreaterThanOrEqual(11);
    const position = at(first);
    fireEvent.click(cameras.getByRole("button", { name: "Gate" }));
    expect(time(), "the same moment").toBe(before);
    await pass(50);
    expect(screen.getByRole("button", { name: "Gate larger" })).toHaveAttribute("aria-pressed", "true");
    expect(at(player()) - position).toBeCloseTo(0.05, 2);
    await pass(20_000);
    expect(shown()).toEqual(["Gate"]);
  });

  it("keeps the footage paused when choosing a camera at the same moment", async () => {
    incidents = [{ ...filmed, footage: footage([["gate", start, start + 60], ["yard", start, start + 60]]) }, cat];
    await watch();
    await goTo(10);
    press("Pause the footage");
    const cameras = within(screen.getByRole("group", { name: "Camera" }));
    fireEvent.click(cameras.getByRole("button", { name: "Yard" }));
    await pass(1000);
    expect(screen.getByRole("button", { name: "Yard larger" })).toHaveAttribute("aria-pressed", "true");
    expect(isPlaying()).toBe(false);
    expect(time()).toBe(10);
  });

  it("shows only cameras where something was tracked, and a quiet one when it is chosen", async () => {
    const both = footage([["gate", start, start + 60], ["yard", start, start + 60]]);
    const [first, second] = both.pieces;
    incidents = [{ ...filmed, footage: { ...both, pieces: [{ ...first, tracked: [[(start + 2) * 1000, (start + 50) * 1000]] }, { ...second, tracked: [[(start + 30) * 1000, (start + 40) * 1000]] }] } }, cat];
    await watch();
    await goTo(10);
    expect(shown()).toEqual(["Gate"]);
    press("Pause the footage");
    fireEvent.click(within(screen.getByRole("group", { name: "Camera" })).getByRole("button", { name: "Yard" }));
    await pass(50);
    expect(shown()).toEqual(["Gate", "Yard"]);
    expect(screen.getByRole("button", { name: "Yard larger" })).toHaveAttribute("aria-pressed", "true");
    expect(time(), "the same moment").toBe(10);
    expect(isPlaying()).toBe(false);
    await goTo(35);
    expect(shown()).toEqual(["Gate", "Yard"]);
    await goTo(48);
    expect(shown()).toEqual(["Gate"]);
  });

  it("does not take along the camera it showed when the track is dragged", async () => {
    const both = footage([["gate", start, start + 60], ["yard", start, start + 60]]);
    const [first, second] = both.pieces;
    incidents = [{ ...filmed, footage: { ...both, pieces: [{ ...first, tracked: [[start * 1000, (start + 10) * 1000]] }, { ...second, tracked: [[(start + 40) * 1000, (start + 60) * 1000]] }] } }, cat];
    await watch();
    expect(shown()).toEqual(["Gate"]);
    width(track());
    fireEvent.pointerDown(track(), { button: 0, clientX: 700, pointerId: 1 });
    await pass(50);
    expect(time()).toBeGreaterThan(40);
    expect(shown()).toEqual(["Yard"]);
  });

  it("makes the camera where something began last large when three play, until they are to be the same size", async () => {
    incidents = [{ ...filmed, footage: footage([["gate", start, start + 60], ["yard", start + 10, start + 60], ["street", start + 20, start + 60]]) }, cat];
    await watch();
    await goTo(15);
    expect(screen.queryByRole("button", { name: /larger$/, pressed: true })).not.toBeInTheDocument();
    await goTo(25);
    expect(screen.getByRole("button", { name: "Street larger" })).toHaveAttribute("aria-pressed", "true");
    press("Street larger");
    expect(screen.queryByRole("button", { name: /larger$/, pressed: true })).not.toBeInTheDocument();
    press("Gate larger");
    expect(screen.getByRole("button", { name: "Gate larger" })).toHaveAttribute("aria-pressed", "true");
  });

  it("can be moved through, paused and sped up", async () => {
    await watch();
    await goTo(20);
    expect(at(player())).toBeCloseTo(20, 0);
    key("ArrowRight");
    expect(time()).toBe(25);
    key(" ");
    expect(isPlaying()).toBe(false);
    press("Resume the footage");
    expect(isPlaying()).toBe(true);
    press("Speed 1×");
    await pass(50);
    expect(player().playbackRate).toBe(2);
    key("End");
    await pass(50);
    expect(isPlaying()).toBe(false);
    fireEvent.click(document.querySelector(".clipwall-press")!);
    await pass(50);
    expect(time()).toBe(0);
    expect(isPlaying()).toBe(true);
  });

  it("plays the last seconds again at four times the speed, and shows a near moment while it is paused", async () => {
    await watch();
    await goTo(20);
    press("Speed 1×");
    press("Speed 2×");
    await pass(50);
    expect(player().playbackRate).toBe(4);
    const before = time();
    key("ArrowLeft");
    await pass(50);
    expect(at(player())).toBeLessThan(before - 4);
    key(" ");
    await goTo(10);
    await goTo(11);
    expect(at(player())).toBeCloseTo(11, 0);
  });

  it("seeks back to the start when replaying a short finished segment at four times the speed", async () => {
    incidents = [{ ...filmed, footage: footage([["gate", start, start + 5]]) }, cat];
    await watch();
    press("Speed 1×");
    press("Speed 2×");
    await pass(50);
    key("End");
    await pass(50);
    expect(isPlaying()).toBe(false);
    expect(at(player())).toBeCloseTo(5, 0);
    key(" ");
    await pass(50);
    expect(isPlaying()).toBe(true);
    expect(at(player())).toBeLessThan(1);
    expect(player().paused).toBe(false);
  });

  it("follows the track of the incident", async () => {
    await watch();
    width(track());
    fireEvent.pointerDown(track(), { button: 0, clientX: 1000, pointerId: 1 });
    await pass(50);
    expect(time()).toBeGreaterThan(40);
    expect(screen.queryByRole("button", { name: "Later picture" })).not.toBeInTheDocument();
  });

  it("makes room for the pictures and comes back", async () => {
    await watch();
    await goTo(35);
    press("Show the pictures");
    expect(videos()).toEqual([]);
    expect(canvas()).toHaveAccessibleName(`Yard at ${exactClock(now - 560)}`);
    press("Play the footage");
    await pass(50);
    expect(time(), "the moment of the picture").toBe(35);
    const cameras = within(screen.getByRole("group", { name: "Camera" }));
    expect(cameras.getByRole("button", { name: "Yard" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(cameras.getByRole("button", { name: "Gate" }));
    await pass(50);
    expect(time(), "the start of what it saw").toBe(0);
    expect(cameras.getByRole("button", { name: "Gate" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Older incident" }));
    await pass(400);
    expect(videos()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Newer incident" }));
    await pass(400);
    expect(shown()).toEqual(["Gate"]);
  });

  it("goes on in a longer version when the old one is gone", async () => {
    incidents = [{ ...filmed, footage: footage([["gate", start, start + 30], ["yard", start + 40, start + 200]]) }, cat];
    await watch();
    await goTo(35);
    const longer = footage([["gate", start, start + 35], ["yard", start + 40, start + 230]], { number: 2 });
    await grow({ ...filmed, ended: null, footage: longer });
    const before = time();
    expect(player()).toHaveAttribute("src", "/files/a1/footage-1.mp4");
    fireEvent.error(player());
    expect(player()).toHaveAttribute("src", "/files/a1/footage-2.mp4");
    expect(bar()).toHaveAttribute("aria-valuemax", "225");
    expect(time(), "the same moment").toBe(before + 5);
  });

  it("changes to a longer version when it is paused or over", async () => {
    await watch();
    await goTo(10);
    key(" ");
    await grow({ ...filmed, footage: { ...film, number: 2 } });
    expect(player()).toHaveAttribute("src", "/files/a1/footage-2.mp4");
    expect(time()).toBe(10);
    expect(isPlaying()).toBe(false);
    key("End");
    await pass(50);
    await grow({ ...filmed, footage: footage([["gate", start, start + 30], ["yard", start + 40, start + 90]], { number: 3 }) });
    expect(player()).toHaveAttribute("src", "/files/a1/footage-3.mp4");
    expect(time()).toBeGreaterThanOrEqual(50);
    expect(isPlaying()).toBe(true);
  });

  it("says why it does not play, and tries again", async () => {
    await watch();
    fireEvent.error(player());
    expect(await screen.findByRole("alert")).toHaveTextContent("This browser can’t play the footage.");
    press("Try again");
    expect(player()).toBeInTheDocument();
    clip = () => new Response("Ruru could not read it.", { status: 422 });
    fireEvent.error(player());
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru could not read it.");
  });

  it("stops under an open report", async () => {
    await watch();
    await showReport();
    expect(document.querySelector("video")!.paused).toBe(true);
  });

  it("fills the window where the browser cannot make it full screen, and says when it was cut short", async () => {
    incidents = [{ ...filmed, footage: { ...film, cut: true, missing: true } }];
    await watch();
    expect(screen.getByText("Cut short")).toBeInTheDocument();
    expect(screen.getByText("Parts missing")).toBeInTheDocument();
    key("f");
    expect(screen.getByRole("group", { name: "Footage" })).toHaveClass("is-over");
    key("Escape");
    expect(screen.getByRole("group", { name: "Footage" })).not.toHaveClass("is-over");
  });

  describe("without its quiet parts", () => {
    const quiet: IncidentDetail = { ...filmed, footage: { ...film, triggers: [], pieces: [film.pieces[0], { ...film.pieces[1], tracked: [[(start + 50) * 1000, (start + 55) * 1000]] }] } };
    const skip = () => screen.getByRole("switch", { name: "Skip quiet parts" });
    beforeEach(() => {
      incidents = [quiet, cat];
    });

    it("plays everything until they are skipped, shows what is skipped, and remembers the choice", async () => {
      await watch();
      expect(skip()).not.toBeChecked();
      expect(document.querySelectorAll(".playbar-track s")).toHaveLength(0);
      expect(time()).toBeLessThan(2);
      fireEvent.click(skip());
      await pass(50);
      expect(time(), "3 seconds before something was tracked").toBe(37);
      expect(document.querySelectorAll(".playbar-track s")).toHaveLength(2);
      fireEvent.click(skip());
      expect(document.querySelectorAll(".playbar-track s")).toHaveLength(0);
      fireEvent.click(skip());
      fireEvent.click(screen.getByRole("button", { name: "Older incident" }));
      await pass(400);
      fireEvent.click(screen.getByRole("button", { name: "Newer incident" }));
      await pass(400);
      expect(skip()).toBeChecked();
      expect(time()).toBe(37);
    });

    it("plays a quiet part someone goes into, and starts over without it", async () => {
      await watch();
      fireEvent.click(skip());
      await pass(50);
      await goTo(10);
      await pass(5000);
      expect(time()).toBe(15);
      expect(bar()).toHaveAttribute("aria-valuetext", expect.stringContaining("a quiet part"));
      await goTo(47);
      await pass(1500);
      expect(time(), "to the end").toBe(50);
      expect(isPlaying()).toBe(false);
      key(" ");
      await pass(50);
      expect(time()).toBe(37);
      key("ArrowLeft");
      expect(time(), "before the quiet part").toBe(0);
    });

    it("keeps the moment of the alarm, and has no switch when nothing was tracked", async () => {
      incidents = [{ ...quiet, alarms: [{ at: start + 10, mode: "away", sensors: [] }] }, cat];
      await watch();
      fireEvent.click(skip());
      await pass(50);
      expect(time()).toBe(7);
      key(" ");
      await grow({ ...filmed, footage: { ...film, number: 2 } });
      expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    });
  });

  describe("made when it is asked for", () => {
    const old = { ...gate, footage: null };
    const make = async (name = "Make video") => {
      more();
      pick(name);
      await pass(50);
    };
    const making = (detail: IncidentDetail) => () => {
      incidents = [{ ...detail, video: "making" }, cat];
      return new Response(JSON.stringify(incidents[0]));
    };
    beforeEach(() => {
      access = "admin";
      incidents = [old, cat];
      made = making(old);
    });

    it("says that it is working, then plays the video, and says when parts are missing", async () => {
      await open();
      await make();
      expect(screen.getByText("Making the video…")).toBeInTheDocument();
      more();
      expect(screen.queryByRole("menuitem", { name: /^Make/ })).not.toBeInTheDocument();
      press("Earlier picture");
      await grow({ ...filmed, video: "making" });
      expect(player()).toBeInTheDocument();
      expect(screen.getByText("Still being made")).toBeInTheDocument();
      await grow({ ...filmed, video: "partial" });
      expect(screen.getByText("Parts missing")).toBeInTheDocument();
      expect(screen.getAllByText(/Frigate no longer had all the recordings/)).not.toHaveLength(0);
    });

    it("says when Frigate no longer has the recordings, and can be asked again", async () => {
      await open();
      await make();
      await grow({ ...old, video: "gone" });
      expect(screen.getByText("No video: Frigate no longer has the recordings.")).toBeInTheDocument();
      press("Close this note");
      expect(screen.queryByText(/^No video/)).not.toBeInTheDocument();
      await make();
      expect(screen.getByText("Making the video…")).toBeInTheDocument();
      await grow({ ...old, video: "failed" });
      expect(screen.getByText(/^The video could not be made/)).toBeInTheDocument();
    });

    it("can be made again, and says whether the old one stays", async () => {
      incidents = [filmed, cat];
      made = making(filmed);
      await watch();
      await make("Make video again");
      expect(shown(), "the old one plays on").toEqual(["Gate"]);
      expect(screen.getByText("Still being made")).toBeInTheDocument();
      await grow({ ...filmed, footage: { ...film, number: 2 }, video: null });
      expect(screen.getAllByText("The video was made again.")).not.toHaveLength(0);
      await make("Make video again");
      await grow({ ...filmed, footage: { ...film, number: 2 }, video: "kept" });
      expect(screen.getAllByText(/so the old one stays/)).not.toHaveLength(0);
      expect(screen.queryByText("Parts missing")).not.toBeInTheDocument();
    });

    it("does not say so when the video of an incident that went on is finished", async () => {
      incidents = [{ ...filmed, ended: null, footage: { ...film, more: true } }, cat];
      await watch();
      await grow({ ...filmed, footage: { ...film, more: true }, video: "making" });
      await grow({ ...filmed, footage: { ...film, number: 2 }, video: null });
      expect(screen.queryByText("The video was made again.")).not.toBeInTheDocument();
    });

    it("says why it cannot be asked for", async () => {
      made = () => new Response("Turn on the security agent first.", { status: 422 });
      await open();
      await make();
      expect(screen.getAllByText("Turn on the security agent first.")).not.toHaveLength(0);
      expect(screen.queryByText("Making the video…")).not.toBeInTheDocument();
    });

    it.each([
      ["someone who is no admin", {}, "incidents"],
      ["an incident that goes on", { ended: null }, "admin"],
      ["a report that was asked for", { recent: true }, "admin"],
    ])("is not offered for %s", async (_, change, who) => {
      access = who;
      incidents = [{ ...old, ...change }, cat];
      await open();
      more();
      expect(screen.getByRole("menuitem", { name: "Export" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: /^Make/ })).not.toBeInTheDocument();
    });
  });

  describe("cut by the AI", () => {
    const edit = { at: now, model: "Ollama (eyes-1)", scenes: [{ cameras: ["gate"], from: start + 5, to: start + 15, why: "Someone walks in" }, { cameras: ["yard"], from: start + 45, to: start + 50, why: "They leave" }] };
    const cut = () => screen.getByRole("switch", { name: "AI cut" });
    beforeEach(() => {
      access = "admin";
    });

    it("is made when an admin asks, plays only what was chosen, and leaves the whole video as it is", async () => {
      await watch();
      expect(screen.queryByRole("switch", { name: "AI cut" })).not.toBeInTheDocument();
      editing = () => {
        incidents = [{ ...filmed, edit }, cat];
        return new Response(JSON.stringify(incidents[0]));
      };
      more();
      pick("Make AI cut");
      await pass(50);
      await pass(50);
      expect(cut()).toBeChecked();
      expect(bar()).toHaveAttribute("aria-valuemax", "15");
      expect(screen.getByText("Someone walks in")).toBeInTheDocument();
      expect(at(player())).toBeCloseTo(5, 0);
      await pass(11_000);
      expect(shown()).toEqual(["Yard"]);
      expect(at(player())).toBeGreaterThanOrEqual(35);
      expect(screen.getByText("They leave")).toBeInTheDocument();
      fireEvent.click(cut());
      await pass(50);
      expect(bar()).toHaveAttribute("aria-valuemax", "50");
      expect(shown(), "from the same moment").toEqual(["Yard"]);
      more();
      expect(screen.getByRole("menuitem", { name: "Make AI cut again" })).toBeInTheDocument();
    });

    it("gives way to a moment it left out", async () => {
      window.localStorage.setItem("ruru.ai-cut", "on");
      incidents = [{ ...filmed, edit }, cat];
      await watch();
      expect(cut()).toBeChecked();
      width(track());
      fireEvent.pointerDown(track(), { button: 0, clientX: 1000, pointerId: 1 });
      await pass(50);
      expect(cut()).not.toBeChecked();
      expect(time()).toBeGreaterThan(40);
    });

    it("says why the AI made none", async () => {
      await watch();
      editing = () => new Response("Choose an AI in Settings → Security agent first.", { status: 422 });
      more();
      pick("Make AI cut");
      await pass(50);
      expect(screen.getAllByText(/^Choose an AI/)).not.toHaveLength(0);
      more();
      expect(screen.getByRole("menuitem", { name: "Make AI cut" })).toBeInTheDocument();
    });

    it("keeps Make AI cut hidden for that incident across incident switches while running", async () => {
      let finish: (response: Response) => void = () => {};
      editing = () => new Promise<Response>((resolve) => (finish = resolve));
      await watch();
      more();
      pick("Make AI cut");
      await pass(50);
      fireEvent.click(screen.getByRole("button", { name: "Older incident" }));
      await pass(400);
      fireEvent.click(screen.getByRole("button", { name: "Newer incident" }));
      await pass(400);
      more();
      expect(screen.queryByRole("menuitem", { name: /^Make AI cut/ })).not.toBeInTheDocument();
      more();
      incidents = [{ ...filmed, edit }, cat];
      await act(async () => finish(new Response(JSON.stringify(incidents[0]))));
      await pass(50);
      more();
      expect(screen.getByRole("menuitem", { name: "Make AI cut again" })).toBeInTheDocument();
    });
  });

  it("waits for the video to be ready", async () => {
    await open();
    unready = ["Gate"];
    key("ArrowRight");
    const before = time();
    await pass(3000);
    expect(time()).toBe(before);
    unready = [];
    await pass(2000);
    expect(time()).toBeGreaterThan(before);
  });
});
