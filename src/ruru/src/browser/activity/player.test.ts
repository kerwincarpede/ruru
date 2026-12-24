import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayer, type Player } from "./player";

let frames: ((wall: number) => void)[];
let wall: number;
let player: Player;
let stop: () => void;
const listener = vi.fn();

const pass = (seconds: number) => {
  for (let spent = 0; spent < seconds - 1e-9; spent += 0.02) {
    wall += 20;
    for (const frame of frames.splice(0)) frame(wall);
  }
};
const hide = (hidden: boolean) => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  frames = [];
  wall = 0;
  listener.mockReset();
  vi.stubGlobal("requestAnimationFrame", (frame: (wall: number) => void) => frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => void (frames = []));
  player = createPlayer();
  player.load({ total: 10, stops: [1, 4, 8], live: false }, 0);
  stop = player.subscribe(listener);
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the player", () => {
  it("asks for no frames at rest", () => {
    expect(frames).toHaveLength(0);
    player.play();
    pass(1);
    player.pause();
    expect(frames).toHaveLength(0);
  });

  it("plays to the end, stops, and starts again from the beginning", () => {
    player.play();
    pass(1.02);
    expect(player.now().play).toBeCloseTo(1, 1);
    pass(12);
    expect(player.now()).toMatchObject({ play: 10, playing: false });
    expect(frames).toHaveLength(0);
    player.toggle();
    expect(player.now()).toMatchObject({ play: 0, playing: true });
    player.toggle();
    expect(player.now().playing).toBe(false);
  });

  it("goes faster", () => {
    player.faster();
    player.play();
    pass(1.02);
    expect(player.now().speed).toBe(2);
    expect(player.now().play).toBeCloseTo(2, 1);
  });

  it("does not leap after a long frame", () => {
    player.play();
    pass(0.04);
    wall += 5000;
    pass(0.02);
    expect(player.now().play).toBeLessThan(0.2);
  });

  it("rests while the page is hidden, and goes on when it is back", () => {
    player.play();
    pass(0.5);
    hide(true);
    expect(frames).toHaveLength(0);
    const { play } = player.now();
    hide(false);
    pass(0.2);
    expect(player.now().play).toBeGreaterThan(play);
  });

  it("steps from one thing to the next, and back", () => {
    player.step(1);
    expect(player.now().play).toBeCloseTo(1, 1);
    player.step(1);
    player.step(1);
    player.step(1);
    expect(player.now().play).toBe(10);
    player.step(-1);
    expect(player.now().play).toBeCloseTo(8, 1);
    player.step(-1);
    player.step(-1);
    player.step(-1);
    expect(player.now().play).toBe(0);
  });

  it("stays inside when moved", () => {
    player.seek(99);
    expect(player.now().play).toBe(10);
    player.seek(-4);
    expect(player.now().play).toBe(0);
  });

  it("keeps drawing at now while an incident goes on, and not elsewhere in it", () => {
    player.load({ total: 10, stops: [], live: true }, 10);
    expect(frames).toHaveLength(1);
    player.seek(3);
    expect(frames).toHaveLength(0);
  });

  it("asks for nothing once nobody watches", () => {
    player.play();
    stop();
    expect(frames).toHaveLength(0);
  });
});
