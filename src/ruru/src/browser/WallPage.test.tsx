import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, type SavedLayout, type Settings } from "../app/api";
import { resetBridge } from "../app/bridge";
import type { GridItem } from "../wall/layout";
import BrowserApp from "./BrowserApp";

interface GridProps {
  layout: GridItem[];
  isDraggable: boolean;
  onDragStart: (items: GridItem[], tile: GridItem) => void;
  onDragStop: (items: GridItem[]) => void;
  onResize: (items: GridItem[], old: GridItem, tile: GridItem, placeholder: GridItem) => void;
  onResizeStop: (items: GridItem[]) => void;
  children: ReactNode;
}
const grid = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("react-grid-layout", () => ({
  default: (props: GridProps) => {
    grid.props = props;
    return <div>{props.children}</div>;
  },
}));
const props = () => grid.props as GridProps;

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
  resetBridge();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });
const box = (name: string) => within(screen.getByRole("group", { name: "Cameras on the wall" })).getByRole("button", { name });
const names = () => within(screen.getByRole("group", { name: "Cameras on the wall" })).getAllByRole("button").map((item) => item.textContent);
const places = () => props().layout.map(({ i, x, y, w, h }) => `${i} ${x},${y} ${w}x${h}`);
const open = async () => {
  render(<BrowserApp />);
  await screen.findByRole("group", { name: "Cameras on the wall" });
};
const drag = (items: GridItem[]) => act(() => props().onDragStop(items));
const swapped = [
  { i: "front", x: 12, y: 0, w: 12, h: 12 },
  { i: "garage", x: 0, y: 0, w: 12, h: 12 },
];

describe("arranging the wall", () => {
  it("shows the saved wall as named boxes, and saves a drag only when asked", async () => {
    await open();
    expect(names()).toEqual(["Front", "Garage"]);
    expect(places()).toEqual(["front 0,0 12x12", "garage 12,0 12x12"]);
    expect(button("Save to wall")).toBeDisabled();
    drag(swapped);
    expect(calls.map((call) => call.path)).not.toContain("command/replace_layout");
    fireEvent.click(button("Save to wall"));
    expect(await screen.findByText("Saved. The wall has the new layout.")).toBeInTheDocument();
    expect(now.layouts[URL]).toEqual({ tiles: [tile("front", 12, 0), tile("garage", 0, 0)], hidden: ["pool"] });
    fireEvent.keyDown(box("Front"), { key: "ArrowLeft" });
    expect(screen.queryByText(/^Saved/)).not.toBeInTheDocument();
    fireEvent.click(button("Save to wall"));
    await waitFor(() => expect(now.layouts[URL]).toEqual(layout));
  });

  it("keeps a resized box 16:9 while tiles are locked", async () => {
    await open();
    const resized = { i: "front", x: 0, y: 0, w: 8, h: 12 };
    const placeholder = { ...resized };
    props().onResize([], resized, resized, placeholder);
    expect([resized.h, placeholder.h]).toEqual([8, 8]);
    act(() => props().onResizeStop([resized, { i: "garage", x: 12, y: 0, w: 12, h: 12 }]));
    expect(places()[0]).toBe("front 0,0 8x8");
  });

  it("moves, resizes and hides with the keyboard, saying where the camera is", async () => {
    await open();
    fireEvent.keyDown(box("Front"), { key: "ArrowRight" });
    expect(places()).toEqual(["front 12,0 12x12", "garage 0,0 12x12"]);
    expect(screen.getByText("Front: column 13, row 1, 12 wide, 12 tall.")).toBeInTheDocument();
    fireEvent.keyDown(box("Garage"), { key: "ArrowLeft", shiftKey: true });
    expect(places()[1]).toBe("garage 0,0 11x11");
    fireEvent.keyDown(box("Front"), { key: "Delete" });
    expect(names()).toEqual(["Garage"]);
    expect(box("Garage")).toHaveFocus();
    fireEvent.keyDown(box("Garage"), { key: "a" });
    expect(places()).toEqual(["garage 0,0 11x11"]);
  });

  it("hides the chosen camera, adds hidden ones and undoes each step", async () => {
    await open();
    expect(button("Hide")).toBeDisabled();
    act(() => props().onDragStart([], { i: "garage", x: 12, y: 0, w: 12, h: 12 }));
    expect(box("Garage")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("Hide"));
    expect(names()).toEqual(["Front"]);
    fireEvent.click(button("Show Pool"));
    expect(names()).toEqual(["Front", "Pool"]);
    fireEvent.click(button("Undo"));
    fireEvent.click(button("Undo"));
    expect(places()).toEqual(["front 0,0 12x12", "garage 12,0 12x12"]);
    expect(button("Undo")).toBeDisabled();
    expect(button("Save to wall")).toBeDisabled();
  });

  it("makes the chosen camera larger and smaller, keeping it on the wall", async () => {
    await open();
    expect(button("Larger")).toBeDisabled();
    fireEvent.click(box("Garage"));
    fireEvent.click(button("Larger"));
    expect(places()[1]).toBe("garage 10,0 14x14");
    expect(screen.getByText("Unsaved. The wall still has its old layout.")).toBeInTheDocument();
    fireEvent.click(button("Smaller"));
    fireEvent.click(button("Smaller"));
    expect(places()[1]).toMatch(/ 10x10$/);
    fireEvent.click(button("Undo"));
    fireEvent.click(button("Undo"));
    fireEvent.click(button("Undo"));
    expect(screen.getByText("As it is on the wall now.")).toBeInTheDocument();
  });

  it("moves only the chosen camera by touch, so the page still scrolls", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} }));
    await open();
    const held = () => props().layout.map((item) => (item as { isDraggable?: boolean }).isDraggable);
    expect(held()).toEqual([false, false]);
    fireEvent.click(box("Garage"));
    expect(held()).toEqual([false, undefined]);
  });

  it("says so when every camera is hidden", async () => {
    await open();
    for (const name of ["Front", "Garage"]) fireEvent.keyDown(box(name), { key: "Delete" });
    expect(screen.getByText(/^Every camera is hidden/)).toBeInTheDocument();
  });

  it("says why a layout could not be saved, and keeps it", async () => {
    delete answers["command/replace_layout"];
    await open();
    drag(swapped);
    fireEvent.click(button("Save to wall"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer for command/replace_layout");
    expect(places()[0]).toBe("front 12,0 12x12");
    expect(button("Save to wall")).toBeEnabled();
  });
});

describe("a wall that changed since the editor opened", () => {
  const theirs: SavedLayout = { tiles: [tile("front", 0, 0, 24)], hidden: ["garage", "pool"] };
  const clash = async () => {
    await open();
    now = { ...now, layouts: { [URL]: theirs } };
    drag(swapped);
    fireEvent.click(button("Save to wall"));
    await screen.findByRole("dialog", { name: "The wall has changed" });
    expect(now.layouts[URL]).toEqual(theirs);
  };

  it("is replaced only when asked", async () => {
    await clash();
    fireEvent.click(button("Replace it"));
    expect(await screen.findByText(/^Saved/)).toBeInTheDocument();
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
    expect(places()).toEqual(["front 0,0 24x24"]);
    expect(button("Save to wall")).toBeDisabled();
  });

  it("stays while the browser's layout waits", async () => {
    await clash();
    await waitFor(() => expect(button("Use the wall’s layout")).toHaveFocus());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(places()[0]).toBe("front 12,0 12x12");
    expect(now.layouts[URL]).toEqual(theirs);
  });
});

describe("the display options", () => {
  it("change the wall at once, keep other choices and leave the editor alone", async () => {
    await open();
    drag(swapped);
    now = { ...now, wall: { ...now.wall, dynamicWall: true } };
    fireEvent.click(screen.getByLabelText("Keep tiles 16:9"));
    await waitFor(() => expect(screen.getByLabelText("Keep tiles 16:9")).not.toBeChecked());
    expect(now.wall).toEqual({ ...DEFAULT_WALL_OPTIONS, dynamicWall: true, lockRatio: false });
    expect(screen.getByLabelText("Dynamic wall")).toBeChecked();
    expect(places()[0]).toBe("front 12,0 12x12");
    fireEvent.click(screen.getByLabelText("Full screen"));
    await waitFor(() => expect(screen.getByLabelText("Full screen")).toBeChecked());
    expect(calls).toContainEqual({ path: "command/set_full_screen", body: { fullScreen: true } });
  });

  it("say why one could not be changed", async () => {
    delete answers["command/set_full_screen"];
    await open();
    fireEvent.click(screen.getByLabelText("Full screen"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer for command/set_full_screen");
    expect(screen.getByLabelText("Full screen")).not.toBeChecked();
  });
});

describe("leaving with unsaved changes", () => {
  const link = (name: string) => within(screen.getByRole("navigation", { name: "Ruru" })).getByRole("link", { name });
  const asked = () => screen.findByRole("dialog", { name: "Leave without saving?" });

  it("asks first, and keeps them on staying", async () => {
    await open();
    drag(swapped);
    fireEvent.click(link("Settings"));
    await asked();
    fireEvent.click(button("Stay"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/wall");
    expect(places()[0]).toBe("front 12,0 12x12");
    fireEvent.click(link("Settings"));
    await asked();
    fireEvent.click(button("Leave"));
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings");
    fireEvent.click(link("Wall"));
    await screen.findByRole("group", { name: "Cameras on the wall" });
    expect(places()[0]).toBe("front 0,0 12x12");
  });

  it("asks before Back too, and then goes there", async () => {
    window.history.replaceState(null, "", "/settings");
    render(<BrowserApp />);
    await screen.findByRole("heading", { level: 1, name: "Settings" });
    fireEvent.click(link("Wall"));
    await screen.findByRole("group", { name: "Cameras on the wall" });
    drag(swapped);
    act(() => window.history.back());
    await asked();
    expect(window.location.pathname).toBe("/wall");
    expect(places()[0]).toBe("front 12,0 12x12");
    fireEvent.click(button("Leave"));
    await waitFor(() => expect(window.location.pathname).toBe("/settings"));
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  });

  it("has the browser ask before the tab closes, only while there are any", async () => {
    await open();
    const closes = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(closes()).toBe(true);
    drag(swapped);
    expect(closes()).toBe(false);
    fireEvent.click(button("Save to wall"));
    await screen.findByText(/^Saved/);
    await waitFor(() => expect(closes()).toBe(true));
    fireEvent.click(link("Settings"));
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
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
    drag(swapped);
    await act(async () => fail());
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruru can’t reach Frigate");
    expect(places()[0]).toBe("front 12,0 12x12");
    answers["command/frigate_cameras"] = cameras;
    fireEvent.click(button("Try again"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(places()[0]).toBe("front 12,0 12x12");
    fireEvent.click(button("Save to wall"));
    await screen.findByText(/^Saved/);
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
    expect(within(await screen.findByText(/^There are no cameras yet/)).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings/frigate");
    unmount();
    now = saved;
    answers["command/frigate_cameras"] = () => [];
    render(<BrowserApp />);
    expect(await screen.findByText("Frigate has no cameras.")).toBeInTheDocument();
  });
});
