import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pictures, Seen } from "./pictures";
import { createScreen, type Screen } from "./screen";

const image = (width: number, height = (width * 9) / 16) => ({ width, height }) as ImageBitmap;

let seen: Record<string, Partial<Seen>>;
let listeners: Map<string, () => void>;
let root: HTMLElement;
let canvas: HTMLCanvasElement;
let screen: Screen;
let drawn: ImageBitmap[];

const come = (key: string, more: Partial<Seen>) => {
  seen[key] = { ...seen[key], ...more };
  listeners.get(key)?.();
};
const waiting = () => root.hasAttribute("data-waiting");

beforeEach(() => {
  seen = {};
  drawn = [];
  listeners = new Map();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: (from: ImageBitmap) => drawn.push(from) } as never);
  root = document.createElement("div");
  canvas = document.createElement("canvas");
  const pictures = {
    seen: (key: string) => ({ full: null, small: null, failed: false, ...seen[key] }),
    subscribe: (key: string, listener: () => void) => {
      listeners.set(key, listener);
      return () => listeners.delete(key);
    },
  } as unknown as Pictures;
  screen = createScreen(root, canvas, document.createElement("canvas"), pictures);
});
afterEach(() => vi.restoreAllMocks());

describe("the screen", () => {
  it("shows a picture that is there in the same turn", () => {
    seen.a = { full: image(1280) };
    screen.show("a");
    expect(canvas.dataset.shown).toBe("a");
    expect(canvas.dataset.sharp).toBe("true");
    expect(waiting()).toBe(false);
  });

  it("never passes an old picture off as the new one", () => {
    seen.a = { full: image(1280) };
    screen.show("a");
    screen.show("b");
    expect(waiting()).toBe(true);
    come("b", { small: image(320) });
    expect(waiting()).toBe(false);
    expect(canvas.dataset).toMatchObject({ shown: "b", sharp: "false" });
    expect(canvas.width).toBe(1280);
    come("b", { full: image(1280) });
    expect(canvas.dataset.sharp).toBe("true");
  });

  it("leaves a late picture out", () => {
    screen.show("a");
    screen.show("b");
    come("a", { full: image(1280) });
    expect(drawn).toHaveLength(0);
    screen.show(null);
    expect(canvas.dataset.wanted).toBe("");
  });

  it("draws the same picture once", () => {
    seen.a = { full: image(1280) };
    screen.show("a");
    const times = drawn.length;
    screen.show("a");
    come("a", {});
    expect(drawn).toHaveLength(times);
  });

  it("fills the stage only with a picture of nearly its shape", () => {
    screen.fit({ width: 390, height: 219 });
    seen.a = { full: image(1280) };
    seen.b = { full: image(1280, 960) };
    screen.show("a");
    expect(root.hasAttribute("data-filled")).toBe(true);
    screen.show("b");
    expect(root.hasAttribute("data-filled")).toBe(false);
    expect(screen.size()).toMatchObject({ width: 1280, height: 960 });
    screen.stop();
    expect(listeners.size).toBe(0);
  });
});
