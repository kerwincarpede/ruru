import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Seen } from "./pictures";
import Still from "./Still";

const store = vi.hoisted(() => ({ seen: {} as Partial<Seen>, tell: () => {}, keep: vi.fn(), drop: vi.fn() }));
vi.mock("./pictures", () => ({
  pictures: {
    seen: () => ({ full: null, small: null, failed: false, ...store.seen }),
    subscribe: (_: string, listener: () => void) => {
      store.tell = listener;
      return () => {};
    },
    keep: (...asked: unknown[]) => {
      store.keep(...asked);
      return store.drop;
    },
  },
}));

const image = (width: number, height: number) => ({ width, height }) as ImageBitmap;
const come = (seen: Partial<Seen>) =>
  act(() => {
    store.seen = seen;
    store.tell();
  });
const drawImage = vi.fn();

beforeEach(() => {
  store.seen = {};
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
});
afterEach(() => vi.restoreAllMocks());

it("draws the small picture, whole when it is not wide", () => {
  const { container, unmount } = render(<Still picture="one/a" />);
  const canvas = container.querySelector("canvas") as HTMLCanvasElement;
  expect(store.keep).toHaveBeenCalledWith("one/a", false);
  come({ small: image(320, 180), full: image(1280, 720) });
  expect([canvas.width, canvas.classList.contains("is-whole")]).toEqual([320, false]);
  come({ small: image(240, 320) });
  expect([canvas.width, canvas.classList.contains("is-whole")]).toEqual([240, true]);
  unmount();
  expect(store.drop).toHaveBeenCalledOnce();
});

it("draws the large one over the small one where it is large", () => {
  const { container } = render(<Still picture="one/a" large />);
  const canvas = container.querySelector("canvas") as HTMLCanvasElement;
  expect(store.keep).toHaveBeenCalledWith("one/a", true);
  come({ small: image(320, 180) });
  come({ small: image(320, 180), full: image(1280, 720) });
  expect(canvas.width).toBe(1280);
  store.tell();
  expect(drawImage).toHaveBeenCalledTimes(2);
});

it("gives way when the picture is lost, or was never there", () => {
  const { container, rerender } = render(<Still picture="one/a" />);
  expect(container.querySelector("svg")).toBeNull();
  come({ failed: true });
  expect(container.querySelector("svg")).not.toBeNull();
  rerender(<Still picture={null} />);
  expect(container.querySelector("canvas")).toBeNull();
});
