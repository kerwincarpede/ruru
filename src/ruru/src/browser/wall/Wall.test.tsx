import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type SavedLayout, type Settings } from "../../app/api";
import { clearMessage } from "../../ui/message";
import { resetBridge } from "../../app/bridge";
import { incidentDetail, incidentItem } from "../../test/incidents";
import { HOLD_MS } from "./Board";
import BrowserApp from "../BrowserApp";

const URL = "http://f";
const tile = (camera: string, x: number, y: number, w = 12) => ({ camera, x, y, w, h: w });
const layout: SavedLayout = { tiles: [tile("front", 0, 0), tile("garage", 12, 0)], hidden: ["pool"] };
const saved: Settings = { frigateUrl: URL, fullScreen: false, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: { [URL]: layout }, dynamicWalls: {} };

let now: Settings;
let answers: Record<string, (body: never) => unknown>;
let calls: { path: string; body: unknown }[];

beforeEach(() => {
  window.history.replaceState(null, "", "/wall");
  now = saved;
  calls = [];
  answers = {
    session: () => ({ name: "Alex", access: "admin" }),
    "command/get_settings": () => now,
    "command/app_info": () => ({ name: "Ruru", version: "1.2.3", securityAgent: false }),
    "command/frigate_cameras": () => ["front", "garage", "pool"].map((name) => ({ name, enabled: true, mainStream: name, subStream: name })),
    "command/replace_layout": ({ server, before, layout: next }: { server: string; before: SavedLayout | null; layout: SavedLayout }) => {
      const same = JSON.stringify(before) === JSON.stringify(now.layouts[server] ?? null);
      if (same) now = { ...now, layouts: { ...now.layouts, [server]: next } };
      return { saved: same, settings: now };
    },
    "command/save_wall_options": ({ options }: { options: Settings["wall"] }) => {
      now = { ...now, wall: options };
      return null;
    },
    "command/set_full_screen": () => null,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace("/api/", "");
    const body = JSON.parse(init.body as string) as never;
    calls.push({ path, body });
    const result = await answers[path]?.(body);
    return result === undefined ? new Response(`No answer for ${path}`, { status: 422 }) : new Response(JSON.stringify(result));
  });
});
afterEach(() => {
  clearMessage();
  resetBridge();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });
const box = (name: string) => within(screen.getByRole("group", { name: "Cameras on the wall" })).getByRole("button", { name });
const names = () => within(screen.getByRole("group", { name: "Cameras on the wall" })).getAllByRole("button").map((item) => item.getAttribute("aria-label"));
const STEP = { x: 356 / 24, y: ((360 - 100) / 24) * 0.5625 + 2.25 };
const places = () =>
  names().map((name) => {
    const { left, top, width, height } = (box(name as string).parentElement as HTMLElement).style;
    const cell = (size: string, by: number, gap: number) => Math.round((parseFloat(size) + gap) / by);
    return `${name} ${cell(left, STEP.x, -4)},${cell(top, STEP.y, -4)} ${cell(width, STEP.x, 4)}x${cell(height, STEP.y, 2.25)}`;
  });
const at = (x: number, y: number) => ({ clientX: 4 + x * STEP.x, clientY: 4 + y * STEP.y });
const mouse = { pointerType: "mouse", isPrimary: true, button: 0 };
const finger = { pointerType: "touch", isPrimary: true, button: 0 };
const open = async () => {
  render(<BrowserApp />);
  await screen.findByRole("group", { name: "Cameras on the wall" });
};
const carry = (from: HTMLElement, start: [number, number], end: [number, number]) => {
  fireEvent.pointerDown(from, { ...mouse, ...at(...start) });
  fireEvent.pointerMove(from, { ...mouse, ...at(...end) });
};
const drop = (from: HTMLElement, end: [number, number]) => fireEvent.pointerUp(from, { ...mouse, ...at(...end) });
const swap = () => {
  const front = box("Front");
  carry(front, [6, 6], [18, 5]);
  drop(front, [18, 5]);
};
const unsaved = () => screen.queryByRole("button", { name: "Save to wall" }) !== null;
const toldSaved = () => screen.findAllByText("Saved. The wall has the new layout.");
const corner = (name: string) => box(name).parentElement?.querySelector(".wall-board-corner") as HTMLElement;

describe("arranging the wall", () => {
  it("shows the saved wall as named boxes, and saves a drag only when asked", async () => {
    await open();
    expect(names()).toEqual(["Front", "Garage"]);
    expect(places()).toEqual(["Front 0,0 12x12", "Garage 12,0 12x12"]);
    expect(unsaved()).toBe(false);
    swap();
    expect(screen.getByText("Not on the wall yet")).toBeInTheDocument();
    expect(calls.map((call) => call.path)).not.toContain("command/replace_layout");
    fireEvent.click(button("Save to wall"));
    await toldSaved();
    expect(now.layouts[URL]).toEqual({ tiles: [tile("front", 12, 0), tile("garage", 0, 0)], hidden: ["pool"] });
    expect(screen.queryByText("Not on the wall yet")).not.toBeInTheDocument();
    expect(document.querySelector(".wall-page-bar")).toHaveFocus();
    fireEvent.keyDown(box("Front"), { key: "ArrowLeft" });
    fireEvent.click(button("Save to wall"));
    await waitFor(() => expect(now.layouts[URL]).toEqual(layout));
  });

  it("marks the camera to swap with, and moves nothing else until the drop", async () => {
    await open();
    const front = box("Front");
    const height = () => (document.querySelector(".wall-board-tiles") as HTMLElement).style.height;
    const before = height();
    carry(front, [6, 6], [18, 5]);
    expect(screen.getByText("Swap with Garage")).toBeInTheDocument();
    expect(box("Garage").parentElement).toHaveClass("is-target");
    expect(places()).toEqual(["Front 0,0 12x12", "Garage 12,0 12x12"]);
    expect(height()).toBe(before);
    drop(front, [18, 5]);
    expect(places()).toEqual(["Front 12,0 12x12", "Garage 0,0 12x12"]);
    expect(screen.getByText("Front and Garage changed places.")).toBeInTheDocument();
    expect(box("Front")).toHaveAccessibleDescription("Right ½ width");
  });

  it("takes a camera to the bottom, and puts it back on Escape or outside the wall", async () => {
    await open();
    const front = box("Front");
    carry(front, [6, 6], [18, 14]);
    expect(screen.getByText("Move to the bottom")).toHaveClass("is-target");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("Move to the bottom")).not.toBeInTheDocument();
    drop(front, [18, 14]);
    carry(front, [6, 6], [40, 5]);
    drop(front, [40, 5]);
    expect(unsaved()).toBe(false);
    carry(front, [6, 6], [18, 14]);
    drop(front, [18, 14]);
    expect(places()).toEqual(["Front 12,12 12x12", "Garage 12,0 12x12"]);
  });

  it("keeps a resized box 16:9 while tiles are locked", async () => {
    await open();
    carry(corner("Front"), [12, 12], [8, 11]);
    expect(places()).toEqual(["Front 0,0 8x8", "Garage 12,0 12x12"]);
    drop(corner("Front"), [8, 11]);
    expect(places()[0]).toBe("Front 0,0 8x8");
    expect(unsaved()).toBe(true);
  });

  it("picks the camera when clicking a hovered resize corner and releases on lostpointercapture", async () => {
    await open();
    fireEvent.click(corner("Front"));
    expect(box("Front")).toHaveAttribute("aria-pressed", "true");
    carry(box("Front"), [6, 6], [18, 5]);
    expect(screen.getByText("Swap with Garage")).toBeInTheDocument();
    fireEvent.lostPointerCapture(box("Front"));
    expect(screen.queryByText("Swap with Garage")).not.toBeInTheDocument();
  });

  it("follows the page as it scrolls under a carried camera", async () => {
    await open();
    const scrolled = vi.fn();
    Element.prototype.scrollBy = scrolled as never;
    const board = document.querySelector(".wall-board-tiles") as HTMLElement;
    const edge = vi.spyOn(board, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, bottom: 2000 } as DOMRect);
    const front = box("Front");
    fireEvent.pointerDown(front, { ...mouse, ...at(6, 6) });
    fireEvent.pointerMove(front, { ...mouse, clientX: 4 + 6 * STEP.x, clientY: window.innerHeight - 10 });
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    expect(scrolled.mock.calls[0][1]).toBeGreaterThan(0);
    fireEvent.pointerMove(front, { ...mouse, ...at(18, 5) });
    edge.mockReturnValue({ left: 0, top: -400, bottom: 1600 } as DOMRect);
    fireEvent.scroll(window);
    expect(screen.queryByText("Swap with Garage")).not.toBeInTheDocument();
    fireEvent.pointerCancel(front);
    expect(places()[0]).toBe("Front 0,0 12x12");
    scrolled.mockRestore();
  });

  it("moves, resizes and hides with the keyboard, saying where the camera is", async () => {
    await open();
    fireEvent.keyDown(box("Front"), { key: "ArrowRight" });
    expect(places()).toEqual(["Front 12,0 12x12", "Garage 0,0 12x12"]);
    expect(screen.getByText("Front: Right, ½ width. Column 13, row 1.")).toBeInTheDocument();
    fireEvent.keyDown(box("Garage"), { key: "ArrowLeft", shiftKey: true });
    expect(places()[1]).toBe("Garage 0,0 11x11");
    fireEvent.keyDown(box("Front"), { key: "Delete" });
    expect(names()).toEqual(["Garage"]);
    expect(box("Garage")).toHaveFocus();
    fireEvent.keyDown(box("Garage"), { key: "a" });
    expect(places()).toEqual(["Garage 0,0 11x11"]);
  });

  it("hides the chosen camera, adds hidden ones and undoes each step", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "Hide" })).not.toBeInTheDocument();
    carry(box("Garage"), [18, 6], [19, 6]);
    drop(box("Garage"), [18, 6]);
    expect(box("Garage")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("Hide"));
    expect(names()).toEqual(["Front"]);
    fireEvent.click(button("Show Pool"));
    expect(names()).toEqual(["Front", "Pool"]);
    fireEvent.click(button("Undo"));
    fireEvent.click(button("Undo"));
    expect(places()).toEqual(["Front 0,0 12x12", "Garage 12,0 12x12"]);
    expect(unsaved()).toBe(false);
  });

  it("makes the chosen camera larger and smaller, keeping it on the wall", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "Larger" })).not.toBeInTheDocument();
    fireEvent.click(box("Garage"));
    fireEvent.click(button("Larger"));
    expect(places()[1]).toBe("Garage 10,0 14x14");
    expect(screen.getByText("Not on the wall yet")).toBeInTheDocument();
    fireEvent.click(button("Smaller"));
    fireEvent.click(button("Smaller"));
    expect(places()[1]).toMatch(/ 10x10$/);
    fireEvent.click(button("Undo"));
    fireEvent.click(button("Undo"));
    fireEvent.click(button("Undo"));
    expect(unsaved()).toBe(false);
  });

  it("keeps the original finger in charge when another touches the wall", async () => {
    await open();
    const front = box("Front");
    const other = box("Garage");
    const primary = { ...finger, pointerId: 1 };
    const second = { ...finger, isPrimary: false, pointerId: 2, ...at(18, 5) };
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(front, { ...primary, ...at(6, 6) });
      act(() => void vi.advanceTimersByTime(HOLD_MS));
      fireEvent.pointerDown(other, second);
      fireEvent.pointerMove(other, second);
      fireEvent.pointerUp(other, second);
      fireEvent.lostPointerCapture(other, second);
      expect(places()[0]).toBe("Front 0,0 12x12");
      fireEvent.pointerMove(front, { ...primary, ...at(18, 5) });
      fireEvent.pointerUp(front, { ...primary, ...at(18, 5) });
      expect(places()[0]).toBe("Front 12,0 12x12");
    } finally {
      vi.useRealTimers();
    }
  });

  it("picks a camera up with a long press, and leaves a quick swipe to the page", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} }));
    await open();
    expect(screen.getByText("Hold a camera and drag it onto another")).toBeInTheDocument();
    const front = box("Front");
    vi.useFakeTimers();
    try {
      const stopped = () => !fireEvent(front, new Event("touchmove", { bubbles: true, cancelable: true }));
      fireEvent.pointerDown(front, { ...finger, ...at(6, 6) });
      fireEvent.pointerMove(front, { ...finger, ...at(18, 5) });
      act(() => void vi.advanceTimersByTime(HOLD_MS));
      expect(stopped()).toBe(false);
      fireEvent.pointerUp(front, { ...finger, ...at(18, 5) });
      expect(places()[0]).toBe("Front 0,0 12x12");
      fireEvent.pointerDown(front, { ...finger, ...at(6, 6) });
      act(() => void vi.advanceTimersByTime(HOLD_MS));
      expect(box("Front")).toHaveAttribute("aria-pressed", "true");
      expect(stopped()).toBe(true);
      fireEvent.pointerMove(front, { ...finger, ...at(18, 5) });
      fireEvent.pointerUp(front, { ...finger, ...at(18, 5) });
      expect(places()[0]).toBe("Front 12,0 12x12");
      expect(fireEvent.contextMenu(front)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when every camera is hidden", async () => {
    await open();
    for (const name of ["Front", "Garage"]) fireEvent.keyDown(box(name), { key: "Delete" });
    expect(screen.getByText(/^Every camera is hidden/)).toBeInTheDocument();
  });

  it("says why a layout could not be saved, and keeps it", async () => {
    delete answers["command/replace_layout"];
    await open();
    swap();
    fireEvent.click(button("Save to wall"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer for command/replace_layout");
    expect(places()[0]).toBe("Front 12,0 12x12");
    expect(unsaved()).toBe(true);
  });
});

const rowNames = () => within(screen.getByRole("region", { name: /^Cameras/ })).getAllByRole("listitem").map((row) => row.querySelector(".name")?.textContent);

describe("the shapes", () => {
  const pressed = (name: string) => button(name).getAttribute("aria-pressed");

  it("makes every camera equal, or one large, as steps to undo and save", async () => {
    await open();
    expect(pressed("All equal")).toBe("true");
    fireEvent.click(button("Show Pool"));
    expect(places()).toHaveLength(3);
    fireEvent.click(button("One large"));
    expect(pressed("One large")).toBe("true");
    const [first, ...rest] = places().map((place) => Number(place.split(" ")[2].split("x")[0]));
    expect(rest).toHaveLength(2);
    expect(Math.max(first, ...rest)).toBeGreaterThan(Math.min(first, ...rest));
    fireEvent.click(button("All equal"));
    expect(new Set(places().map((place) => place.split(" ")[2])).size).toBe(1);
    expect(calls.map((call) => call.path)).not.toContain("command/replace_layout");
    for (let step = 0; step < 3; step += 1) fireEvent.click(button("Undo"));
    expect(places()).toEqual(["Front 0,0 12x12", "Garage 12,0 12x12"]);
    expect(unsaved()).toBe(false);
  });

  it("makes a camera from the list large, and equal again", async () => {
    await open();
    fireEvent.click(button("Show Pool"));
    fireEvent.click(button("Make Garage large"));
    expect(button("Make Garage large")).toHaveAttribute("aria-pressed", "true");
    expect(button("Make Front large")).toHaveAttribute("aria-pressed", "false");
    const width = (name: string) => Number(places().find((place) => place.startsWith(name))?.split(" ")[2].split("x")[0]);
    expect(width("Garage")).toBeGreaterThan(width("Front"));
    fireEvent.click(button("Make Garage large"));
    expect(width("Garage")).toBe(width("Front"));
  });

  it("has neither pressed for a wall of one's own", async () => {
    await open();
    fireEvent.click(button("Show Pool"));
    fireEvent.click(box("Garage"));
    fireEvent.click(button("Smaller"));
    fireEvent.click(button("Smaller"));
    fireEvent.click(box("Pool"));
    fireEvent.click(button("Smaller"));
    expect(pressed("All equal")).toBe("false");
    expect(pressed("One large")).toBe("false");
  });
});

describe("the list of cameras", () => {
  it("chooses, hides and shows them, and counts those on the wall", async () => {
    await open();
    expect(screen.getByText("2 of 3 shown")).toBeInTheDocument();
    expect(rowNames()).toEqual(["Front", "Garage", "Pool"]);
    const row = within(screen.getByRole("region", { name: /^Cameras/ }));
    fireEvent.click(row.getByRole("button", { name: "Garage" }));
    expect(box("Garage")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(row.getByRole("button", { name: "Garage" }));
    expect(box("Garage")).toHaveAttribute("aria-pressed", "false");
    const eye = button("Hide Front");
    eye.focus();
    fireEvent.click(eye);
    expect(names()).toEqual(["Garage"]);
    expect(rowNames()).toEqual(["Garage", "Pool", "Front"]);
    expect(button("Show Front")).toHaveFocus();
    expect(screen.getByText("1 of 3 shown")).toBeInTheDocument();
  });
});

describe("a wall that changed since the editor opened", () => {
  const theirs: SavedLayout = { tiles: [tile("front", 0, 0, 24)], hidden: ["garage", "pool"] };
  const clash = async () => {
    await open();
    now = { ...now, layouts: { [URL]: theirs } };
    swap();
    fireEvent.click(button("Save to wall"));
    await screen.findByRole("dialog", { name: "The wall has changed" });
    expect(now.layouts[URL]).toEqual(theirs);
  };

  it("is replaced only when asked", async () => {
    await clash();
    fireEvent.click(button("Replace it"));
    await toldSaved();
    expect(now.layouts[URL].tiles[0]).toEqual(tile("front", 12, 0));
  });

  it("asks again when it changed once more", async () => {
    await clash();
    now = { ...now, layouts: { [URL]: layout } };
    fireEvent.click(button("Replace it"));
    await waitFor(() => expect(calls.filter((call) => call.path === "command/replace_layout")).toHaveLength(2));
    expect(await screen.findByRole("dialog", { name: "The wall has changed" })).toBeInTheDocument();
    expect(now.layouts[URL]).toEqual(layout);
  });

  it("can be used instead", async () => {
    await clash();
    fireEvent.click(button("Use the wall’s layout"));
    expect(places()).toEqual(["Front 0,0 24x24"]);
    expect(unsaved()).toBe(false);
  });

  it("stays while the browser's layout waits", async () => {
    await clash();
    await waitFor(() => expect(button("Use the wall’s layout")).toHaveFocus());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(places()[0]).toBe("Front 12,0 12x12");
    expect(now.layouts[URL]).toEqual(theirs);
  });
});

describe("the display options", () => {
  it("change the wall at once, keep other choices and leave the editor alone", async () => {
    await open();
    swap();
    now = { ...now, wall: { ...now.wall, dynamicWall: true } };
    fireEvent.click(screen.getByRole("switch", { name: "Keep tiles 16:9" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Keep tiles 16:9" })).not.toBeChecked());
    expect(now.wall).toEqual({ ...DEFAULT_WALL_OPTIONS, dynamicWall: true, lockRatio: false });
    expect(screen.getByRole("switch", { name: "Dynamic wall" })).toBeChecked();
    expect(places()[0]).toBe("Front 12,0 12x12");
    fireEvent.click(screen.getByRole("switch", { name: "Full screen" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Full screen" })).toBeChecked());
    expect(calls).toContainEqual({ path: "command/set_full_screen", body: { fullScreen: true } });
  });

  it("say why one could not be changed", async () => {
    delete answers["command/set_full_screen"];
    await open();
    fireEvent.click(screen.getByRole("switch", { name: "Full screen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer for command/set_full_screen");
    expect(screen.getByRole("switch", { name: "Full screen" })).not.toBeChecked();
  });
});

describe("leaving with unsaved changes", () => {
  const link = (name: string) => within(screen.getByRole("navigation", { name: "Ruru" })).getByRole("link", { name });
  const asked = () => screen.findByRole("dialog", { name: "Leave without saving?" });

  it("asks first, and keeps them on staying", async () => {
    await open();
    swap();
    fireEvent.click(link("Home"));
    await asked();
    fireEvent.click(button("Stay"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/wall");
    expect(places()[0]).toBe("Front 12,0 12x12");
    fireEvent.click(link("Home"));
    await asked();
    fireEvent.click(button("Leave"));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    fireEvent.click(link("Wall"));
    await screen.findByRole("group", { name: "Cameras on the wall" });
    expect(places()[0]).toBe("Front 0,0 12x12");
  });

  it("keeps them while Settings is open over the wall", async () => {
    await open();
    swap();
    fireEvent.click(link("Settings"));
    await screen.findByRole("dialog", { name: "Settings" });
    await screen.findByText("Connected, 3 cameras");
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(places()[0]).toBe("Front 12,0 12x12");
  });

  it("asks before Back too, and then goes there", async () => {
    window.history.replaceState(null, "", "/");
    render(<BrowserApp />);
    fireEvent.click(await screen.findByRole("link", { name: "Wall" }));
    await screen.findByRole("group", { name: "Cameras on the wall" });
    swap();
    act(() => window.history.back());
    await asked();
    await waitFor(() => expect(window.location.pathname).toBe("/wall"));
    expect(places()[0]).toBe("Front 12,0 12x12");
    fireEvent.click(button("Leave"));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("has the browser ask before the tab closes, only while there are any", async () => {
    await open();
    const closes = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(closes()).toBe(true);
    swap();
    expect(closes()).toBe(false);
    fireEvent.click(button("Save to wall"));
    await toldSaved();
    await waitFor(() => expect(closes()).toBe(true));
    fireEvent.click(link("Home"));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });
});

describe("when the cameras can't be read again", () => {
  it("keeps the changes, and says so beside them", async () => {
    window.history.replaceState(null, "", "/settings");
    render(<BrowserApp />);
    await screen.findByText("Connected, 3 cameras");
    const cameras = answers["command/frigate_cameras"];
    let fail = () => {};
    answers["command/frigate_cameras"] = () => new Promise((resolve) => (fail = () => resolve(undefined)));
    fireEvent.click(screen.getByRole("link", { name: "Wall" }));
    await screen.findByRole("group", { name: "Cameras on the wall" });
    swap();
    await act(async () => fail());
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t reach Frigate");
    expect(places()[0]).toBe("Front 12,0 12x12");
    answers["command/frigate_cameras"] = cameras;
    fireEvent.click(button("Try again"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(places()[0]).toBe("Front 12,0 12x12");
    fireEvent.click(button("Save to wall"));
    await toldSaved();
  });
});

describe("what the cameras look like", () => {
  const picture = (camera: string, id: string) => ({ camera, token: `${id}-${camera}`, at: 1000 });
  const wall = (problems: string[]) => ({ wall: { reported: true, shown: true, streams: true, cameras: 2, problems } });

  it("is their newest picture from an incident, never live, and Down for one without a stream", async () => {
    const seen = (...cameras: string[]) => cameras.map((camera) => ({ camera, at: 1000 }));
    const listed = [incidentItem({ id: "2", moments: seen("front", "garage") }), incidentItem({ id: "1", moments: seen("front") })];
    answers["command/app_info"] = () => ({ name: "Ruru", version: "1.2.3", securityAgent: true });
    answers["command/security_incidents"] = () => listed;
    answers["command/security_incident"] = ({ id }: { id: string }) => ({ ...incidentDetail({ id }), pictures: [picture("front", id), ...(id === "2" ? [picture("garage", id)] : [])] });
    answers["command/ruru_status"] = () => wall(["garage"]);
    await open();
    await waitFor(() => expect(box("Front").querySelector("img")?.getAttribute("src")).toContain("2-front"));
    expect(within(box("Garage")).getByText("Down")).toBeInTheDocument();
    expect(box("Garage").querySelector("img")).toBeNull();
    expect(box("Garage")).toHaveAccessibleDescription("Right ½ width, down");
    expect(document.querySelector("video")).toBeNull();
  });
});

describe("without cameras to arrange", () => {
  it("offers to try again when Frigate can't be reached", async () => {
    const cameras = answers["command/frigate_cameras"];
    delete answers["command/frigate_cameras"];
    render(<BrowserApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t reach Frigate");
    answers["command/frigate_cameras"] = cameras;
    fireEvent.click(button("Try again"));
    expect(await screen.findByRole("group", { name: "Cameras on the wall" })).toBeInTheDocument();
  });

  it("leads to Settings before Frigate is set up, and says when it has none", async () => {
    now = { ...saved, frigateUrl: null };
    const { unmount } = render(<BrowserApp />);
    expect(within(await screen.findByText(/^Enter your Frigate address/)).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings/frigate");
    unmount();
    now = saved;
    answers["command/frigate_cameras"] = () => [];
    render(<BrowserApp />);
    expect(await screen.findByRole("heading", { name: "Frigate has no cameras" })).toBeInTheDocument();
  });
});
