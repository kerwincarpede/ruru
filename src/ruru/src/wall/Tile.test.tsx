import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Camera } from "../app/frigate";
import { FAILURE_MEMORY_MS, forgetFailures, Go2rtcPlayer, retryDelay, STALE_MS, STALL_CHECK_MS, STALL_MS, type PlayerOptions } from "./player";
import { AUTO_SETTLE_MS, forgetWidths } from "./streams";
import Tile, { HANDOVER_RETIRE_MS, KEEP_FROZEN_MS, PROBLEM_AFTER_MS } from "./Tile";

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send() {}
  close() {
    this.closed = true;
  }
  static open(): string[] {
    return FakeSocket.all.filter((socket) => !socket.closed).map((socket) => new URL(socket.url).searchParams.get("src") ?? "");
  }
}

class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  readyState = "closed";
}

class FakeResizeObserver {
  static last: FakeResizeObserver | null = null;
  constructor(public callback: () => void) {
    FakeResizeObserver.last = this;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

const camera: Camera = { name: "cam", enabled: true, mainStream: "cam", subStream: "cam_sub" };
const base = "http://frigate";

function videoFor(stream: string): HTMLVideoElement {
  const video = document.querySelector<HTMLVideoElement>(`video[data-stream="${stream}"]`);
  if (!video) throw new Error(`No video plays ${stream}`);
  Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
  return video;
}

function withPicture(video: HTMLVideoElement) {
  vi.spyOn(video, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 180));
  Object.defineProperty(video, "videoWidth", { configurable: true, value: 640 });
  Object.defineProperty(video, "videoHeight", { configurable: true, value: 360 });
}

const refuse = (stream: string) => act(() => {
  const socket = FakeSocket.all.findLast((each) => !each.closed && new URL(each.url).searchParams.get("src") === stream);
  socket?.onmessage?.({ data: JSON.stringify({ type: "error", value: "mse: streams: codecs not matched: video:H265 => video:H264" }) });
});

const fire = (target: EventTarget, type: string) => act(() => {
  target.dispatchEvent(new Event(type));
});

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  forgetFailures();
  forgetWidths();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("MediaSource", FakeMediaSource);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:source", revokeObjectURL: () => {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([128, 128, 128, 255]) })),
  } as unknown as CanvasRenderingContext2D);
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Tile", () => {
  it("falls back to the other stream when the chosen one cannot be decoded", () => {
    render(<Tile base={base} camera={camera} choice="main" live />);
    expect(FakeSocket.open()).toEqual(["cam"]);
    const main = videoFor("cam");
    Object.defineProperty(main, "error", { configurable: true, value: { code: 3 } });
    fire(main, "error");
    expect(screen.getByRole("figure")).toHaveTextContent("Reconnecting…");
    act(() => vi.advanceTimersByTime(retryDelay(0)));
    fire(main, "error");
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
    expect(screen.getByText("Main stream can't play · showing sub stream")).toBeInTheDocument();
  });

  it("says when a camera's only stream cannot be decoded", () => {
    render(<Tile base={base} camera={{ ...camera, subStream: "cam" }} live />);
    const video = videoFor("cam");
    Object.defineProperty(video, "error", { configurable: true, value: { code: 3 } });
    fire(video, "error");
    act(() => vi.advanceTimersByTime(retryDelay(0)));
    fire(video, "error");
    expect(screen.getByRole("figure")).toHaveTextContent("Cam · Can't play this stream");
    expect(FakeSocket.open()).toEqual([]);
  });

  it("shows the other stream when Frigate has the chosen one only in a codec that can't play here", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    fire(videoFor("cam_sub"), "playing");
    rerender(<Tile base={base} camera={camera} choice="main" live />);
    expect(FakeSocket.open()).toEqual(["cam_sub", "cam"]);
    refuse("cam");
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
    expect(screen.getByRole("figure")).toHaveClass("is-playing");
    expect(screen.getByText("Main stream can't play · showing sub stream")).toBeInTheDocument();
  });

  it("says when neither stream can play, without calling the camera lost", () => {
    const onReconnecting = vi.fn();
    const onProblem = vi.fn();
    render(<Tile base={base} camera={camera} choice="main" live onReconnecting={onReconnecting} onProblem={onProblem} />);
    refuse("cam");
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
    refuse("cam_sub");
    refuse("cam");
    expect(FakeSocket.open()).toEqual([]);
    expect(screen.getByRole("figure")).toHaveTextContent("Cam · Can't play this stream");
    expect(screen.queryByText(/showing (main|sub) stream/)).toBeNull();
    act(() => vi.advanceTimersByTime(PROBLEM_AFTER_MS * 2));
    expect(FakeSocket.open()).toEqual([]);
    expect(onReconnecting).not.toHaveBeenCalledWith(true);
    expect(onProblem).toHaveBeenLastCalledWith(true, false);
  });

  it("keeps showing the current stream until the new one shows a frame, then retires it briefly", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    fire(videoFor("cam_sub"), "playing");
    expect(screen.getByRole("figure")).toHaveClass("is-playing");

    rerender(<Tile base={base} camera={camera} live maximised />);
    expect(FakeSocket.open()).toEqual(["cam_sub", "cam"]);
    expect(videoFor("cam_sub")).toHaveClass("is-front");
    expect(screen.getByRole("figure")).toHaveClass("is-playing");
    fire(videoFor("cam"), "playing");
    expect(videoFor("cam")).toHaveClass("is-front");
    expect(videoFor("cam_sub")).toHaveClass("is-retiring");
    expect(FakeSocket.open()).toEqual(["cam_sub", "cam"]);
    act(() => vi.advanceTimersByTime(HANDOVER_RETIRE_MS - 1));
    expect(videoFor("cam_sub")).toHaveClass("is-retiring");
    act(() => vi.advanceTimersByTime(1));
    expect(FakeSocket.open()).toEqual(["cam"]);
    expect(document.querySelector("video.is-retiring")).toBeNull();

    rerender(<Tile base={base} camera={camera} live />);
    expect(FakeSocket.open()).toEqual(["cam", "cam_sub"]);
    fire(videoFor("cam_sub"), "playing");
    expect(videoFor("cam_sub")).toHaveClass("is-front");
    expect(videoFor("cam")).toHaveClass("is-retiring");
    act(() => vi.advanceTimersByTime(HANDOVER_RETIRE_MS));
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
  });

  it("starts a swapped-in stream as far behind as the picture in front", () => {
    const start = vi.spyOn(Go2rtcPlayer.prototype, "start");
    const options = (stream: string) => start.mock.contexts.map((player) => (player as unknown as { options: PlayerOptions }).options).find((own) => own.stream === stream);
    vi.spyOn(Go2rtcPlayer.prototype, "lag").mockImplementation(function (this: Go2rtcPlayer) {
      return (this as unknown as { options: PlayerOptions }).options.stream === "cam_sub" ? 1.7 : 0.9;
    });
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    expect(options("cam_sub")?.replacing?.()).toBeUndefined();
    fire(videoFor("cam_sub"), "playing");
    rerender(<Tile base={base} camera={camera} live maximised />);
    expect(options("cam")?.replacing?.()).toBe(1.7);
  });

  it("waits for two requestVideoFrameCallback frames before swapping streams and retires the outgoing video", () => {
    const pending = new Map<HTMLVideoElement, Map<number, VideoFrameRequestCallback>>();
    let nextId = 1;
    const cancel = vi.fn(function (this: HTMLVideoElement, id: number) {
      pending.get(this)?.delete(id);
    });
    const originalRequest = HTMLVideoElement.prototype.requestVideoFrameCallback;
    const originalCancel = HTMLVideoElement.prototype.cancelVideoFrameCallback;
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback: VideoFrameRequestCallback) {
      const id = nextId++;
      const map = pending.get(this) ?? new Map<number, VideoFrameRequestCallback>();
      map.set(id, callback);
      pending.set(this, map);
      return id;
    };
    HTMLVideoElement.prototype.cancelVideoFrameCallback = cancel;
    const flushFrame = (video: HTMLVideoElement) => {
      const entries = [...(pending.get(video)?.entries() ?? [])];
      pending.get(video)?.clear();
      act(() => {
        for (const [, callback] of entries) callback(0, {} as VideoFrameCallbackMetadata);
      });
    };

    try {
      const { rerender } = render(<Tile base={base} camera={camera} choice="sub" live />);
      const sub = videoFor("cam_sub");
      fire(sub, "playing");
      flushFrame(sub);
      expect(screen.getByRole("figure")).toHaveClass("is-playing");

      rerender(<Tile base={base} camera={camera} choice="sub" live preferMain />);
      const main = videoFor("cam");
      fire(main, "playing");
      flushFrame(main);
      expect(sub).toHaveClass("is-front");
      expect(main).not.toHaveClass("is-front");
      expect(sub).not.toHaveClass("is-retiring");

      fire(main, "error");
      expect(FakeSocket.open()).toEqual(["cam_sub"]);
      act(() => vi.advanceTimersByTime(retryDelay(0)));
      expect(FakeSocket.open()).toEqual(["cam_sub", "cam"]);
      fire(main, "playing");
      flushFrame(main);
      expect(sub).toHaveClass("is-front");
      expect(main).not.toHaveClass("is-front");

      flushFrame(main);
      expect(main).toHaveClass("is-front");
      expect(sub).not.toHaveClass("is-front");
      expect(sub).toHaveClass("is-retiring");
      expect(FakeSocket.open()).toEqual(["cam_sub", "cam"]);

      act(() => vi.advanceTimersByTime(HANDOVER_RETIRE_MS));
      expect(sub).not.toHaveClass("is-retiring");
      expect(FakeSocket.open()).toEqual(["cam"]);

      rerender(<Tile base={base} camera={camera} choice="sub" live />);
      flushFrame(videoFor("cam_sub"));
      rerender(<Tile base={base} camera={camera} choice="sub" live preferMain />);
      expect(cancel).toHaveBeenCalled();
      expect(main).toHaveClass("is-front");

      rerender(<Tile base={base} camera={camera} choice="sub" live />);
      const subAgain = videoFor("cam_sub");
      fire(subAgain, "playing");
      flushFrame(subAgain);
      flushFrame(subAgain);
      expect(main).toHaveClass("is-retiring");
      rerender(<Tile base={base} camera={camera} choice="sub" live={false} />);
      expect(main).not.toHaveClass("is-retiring");
    } finally {
      HTMLVideoElement.prototype.requestVideoFrameCallback = originalRequest;
      HTMLVideoElement.prototype.cancelVideoFrameCallback = originalCancel;
    }
  });

  it("shows the owl at once when the frozen-frame canvas draws transparent", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 0]) })),
    } as unknown as CanvasRenderingContext2D);
    render(<Tile base={base} camera={camera} live />);
    withPicture(videoFor("cam_sub"));
    fire(videoFor("cam_sub"), "playing");
    const figure = screen.getByRole("figure");
    act(() => vi.advanceTimersByTime(STALL_MS));
    expect(figure).toHaveClass("is-reconnecting", "is-lost");
    expect(figure).toHaveTextContent("Reconnecting…");
    expect(figure.querySelector("figcaption")).toHaveTextContent(/^Cam$/);
    const canvas = figure.querySelector("canvas")!;
    expect(canvas).not.toHaveClass("is-shown");
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
  });

  it("keeps the saved-layout stream during takeovers and uses window width only for manual maximise", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const onAutomatic = vi.fn();
    const { rerender } = render(<Tile base={base} camera={camera} live savedWidth={400} onAutomatic={onAutomatic} />);
    expect(onAutomatic).toHaveBeenLastCalledWith("sub");
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
    fire(window, "resize");
    expect(onAutomatic).toHaveBeenLastCalledWith("sub");

    rerender(<Tile base={base} camera={camera} live maximised takeover savedWidth={400} onAutomatic={onAutomatic} />);
    expect(screen.getByRole("figure")).toHaveClass("is-maximised");
    expect(onAutomatic).toHaveBeenLastCalledWith("sub");
    expect(FakeSocket.open()).toEqual(["cam_sub"]);

    rerender(<Tile base={base} camera={camera} live maximised savedWidth={400} onAutomatic={onAutomatic} />);
    expect(onAutomatic).toHaveBeenLastCalledWith("main");
  });

  it("waits for the saved-layout width to settle before switching Automatic streams", () => {
    const onAutomatic = vi.fn();
    const props = { base, camera, live: true, onAutomatic };
    const { rerender } = render(<Tile {...props} savedWidth={400} />);
    expect(FakeSocket.open()).toEqual(["cam_sub"]);

    rerender(<Tile {...props} savedWidth={1000} />);
    act(() => vi.advanceTimersByTime(AUTO_SETTLE_MS - 1));
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
    rerender(<Tile {...props} savedWidth={400} />);
    act(() => vi.advanceTimersByTime(AUTO_SETTLE_MS));
    expect(FakeSocket.open()).toEqual(["cam_sub"]);

    rerender(<Tile {...props} savedWidth={1000} />);
    act(() => vi.advanceTimersByTime(AUTO_SETTLE_MS));
    expect(onAutomatic).toHaveBeenLastCalledWith("main");
    expect(FakeSocket.open()).toEqual(["cam"]);
  });

  it("dims a frozen picture and says how old it is", () => {
    render(<Tile base={base} camera={camera} live />);
    withPicture(videoFor("cam_sub"));
    fire(videoFor("cam_sub"), "playing");
    const figure = screen.getByRole("figure");
    act(() => vi.advanceTimersByTime(STALE_MS));
    expect(figure).toHaveClass("is-stale");
    expect(figure).toHaveTextContent("Cam · Frozen · 4 s old");
    act(() => vi.advanceTimersByTime(STALL_MS - STALE_MS));
    expect(figure).toHaveTextContent("Cam · Reconnecting · 10 s old");
    act(() => vi.advanceTimersByTime(STALL_CHECK_MS));
    expect(figure).toHaveTextContent("Cam · Reconnecting · 12 s old");
    fire(videoFor("cam_sub"), "playing");
    expect(figure).not.toHaveClass("is-stale");
    expect(figure.querySelector("canvas")!.width).toBe(0);
    expect(figure).toHaveTextContent(/^Cam$/);
  });

  it("swaps a frozen picture for the owl once it is old, and never falls back to the snapshot", () => {
    render(<Tile base={base} camera={camera} live />);
    withPicture(videoFor("cam_sub"));
    fire(videoFor("cam_sub"), "playing");
    const figure = screen.getByRole("figure");
    act(() => vi.advanceTimersByTime(STALL_MS));
    expect(figure).toHaveClass("is-reconnecting");
    expect(figure).toHaveTextContent("Cam · Reconnecting · 10 s old");
    const canvas = figure.querySelector("canvas")!;
    expect(canvas).toHaveClass("is-shown");
    expect([canvas.width, canvas.height]).toEqual([320, 180]);
    act(() => vi.advanceTimersByTime(KEEP_FROZEN_MS - STALL_MS));
    expect(figure).toHaveClass("is-lost");
    expect(figure).toHaveTextContent("Reconnecting…");
    expect(figure.querySelector("figcaption")).toHaveTextContent(/^Cam$/);
    expect(canvas).not.toHaveClass("is-shown");
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    fire(videoFor("cam_sub"), "playing");
    expect(figure).not.toHaveClass("is-lost");
    expect(figure).not.toHaveClass("is-reconnecting");
  });

  it("discards the last frame when a reconnecting tile stops streaming", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    const video = videoFor("cam_sub");
    withPicture(video);
    fire(video, "playing");
    fire(video, "error");
    const canvas = screen.getByRole("figure").querySelector("canvas")!;
    expect(canvas.width).toBe(320);
    rerender(<Tile base={base} camera={camera} live={false} />);
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    rerender(<Tile base={base} camera={camera} live />);
    expect(canvas).not.toHaveClass("is-shown");
  });

  it("shows the owl at once when it reconnects with no frame of its own", () => {
    const onReconnecting = vi.fn();
    render(<Tile base={base} camera={camera} live onReconnecting={onReconnecting} />);
    expect(onReconnecting).toHaveBeenLastCalledWith(false);
    act(() => FakeSocket.all[0].onclose?.());
    const figure = screen.getByRole("figure");
    expect(figure).toHaveClass("is-lost");
    expect(figure).toHaveTextContent("Reconnecting…");
    expect(onReconnecting).toHaveBeenLastCalledWith(true);
    act(() => vi.advanceTimersByTime(retryDelay(0)));
    withPicture(videoFor("cam_sub"));
    fire(videoFor("cam_sub"), "playing");
    expect(onReconnecting).toHaveBeenLastCalledWith(false);
  });

  it("reports a problem once a tile has been frozen or reconnecting for a while", () => {
    const onProblem = vi.fn();
    render(<Tile base={base} camera={camera} live onProblem={onProblem} />);
    expect(onProblem).toHaveBeenLastCalledWith(false, false);
    fire(videoFor("cam_sub"), "playing");
    act(() => vi.advanceTimersByTime(STALL_MS));
    expect(onProblem).not.toHaveBeenCalledWith(true, expect.anything());
    act(() => vi.advanceTimersByTime(PROBLEM_AFTER_MS));
    expect(onProblem).toHaveBeenLastCalledWith(true, false);
    fire(videoFor("cam_sub"), "playing");
    expect(onProblem).toHaveBeenLastCalledWith(false, true);
    act(() => vi.advanceTimersByTime(STALL_MS));
    expect(onProblem).toHaveBeenLastCalledWith(false, false);
  });

  it("reports a problem at once when a tile can't play, and nothing while the window is hidden", () => {
    const onProblem = vi.fn();
    const only = { ...camera, subStream: "cam" };
    const { rerender } = render(<Tile base={base} camera={only} live onProblem={onProblem} />);
    const video = videoFor("cam");
    Object.defineProperty(video, "error", { configurable: true, value: { code: 3 } });
    fire(video, "error");
    act(() => vi.advanceTimersByTime(retryDelay(0)));
    fire(video, "error");
    expect(onProblem).toHaveBeenLastCalledWith(true, false);
    onProblem.mockClear();
    rerender(<Tile base={base} camera={only} live={false} onProblem={onProblem} />);
    expect(onProblem).not.toHaveBeenCalled();
  });

  it("chooses the stream for the tile's size once the size settles", () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    let width = 1000;
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width }) as DOMRect);
    const onAutomatic = vi.fn();
    render(<div><Tile base={base} camera={camera} live onAutomatic={onAutomatic} /></div>);
    expect(FakeSocket.open()).toEqual([]);
    act(() => FakeResizeObserver.last?.callback());
    expect(FakeSocket.open()).toEqual(["cam"]);
    expect(onAutomatic).toHaveBeenLastCalledWith("main");

    width = 800;
    act(() => FakeResizeObserver.last?.callback());
    act(() => vi.advanceTimersByTime(AUTO_SETTLE_MS));
    expect(onAutomatic).toHaveBeenLastCalledWith("main");
    width = 600;
    act(() => FakeResizeObserver.last?.callback());
    act(() => vi.advanceTimersByTime(AUTO_SETTLE_MS - 1));
    expect(onAutomatic).toHaveBeenLastCalledWith("main");
    act(() => vi.advanceTimersByTime(1));
    expect(onAutomatic).toHaveBeenLastCalledWith("sub");
    expect(FakeSocket.open()).toEqual(["cam_sub"]);

    const sub = videoFor("cam_sub");
    Object.defineProperty(sub, "videoWidth", { configurable: true, value: 320 });
    fire(sub, "loadedmetadata");
    expect(onAutomatic).toHaveBeenLastCalledWith("main");
    measure.mockRestore();
  });

  it("shows the stream info overlay when asked", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    expect(screen.queryByRole("complementary", { name: "Stream info" })).not.toBeInTheDocument();
    rerender(<Tile base={base} camera={camera} live streamInfo />);
    expect(screen.getByRole("complementary", { name: "Stream info" })).toHaveTextContent("cam_sub");
  });

  it("outlines motion, shows a chip per moving object and highlights an alert", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    const tile = screen.getByRole("figure", { name: "Cam" });
    expect(tile).not.toHaveClass("has-motion");
    rerender(<Tile base={base} camera={camera} live activity={{ motion: true, objects: { person: 1, license_plate: 0 }, review: "detection" }} />);
    expect(tile).toHaveClass("has-motion");
    expect(tile).not.toHaveClass("is-alert");
    expect(screen.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual(["Person"]);
    rerender(<Tile base={base} camera={camera} live activity={{ motion: false, objects: { person: 2, dog: 1 }, review: "alert" }} />);
    expect(tile).toHaveClass("is-alert");
    expect(tile).not.toHaveClass("has-motion");
    expect(screen.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual(["Person ×2", "Dog"]);
    expect(screen.getByText("· Alert")).toBeInTheDocument();
    rerender(<Tile base={base} camera={camera} live activity={{ motion: false, objects: {}, review: "none" }} />);
    expect(tile).not.toHaveClass("is-alert");
    expect(screen.queryByRole("list", { name: "Objects in view" })).not.toBeInTheDocument();
  });

  it("shows a quiet owl while it has neither a snapshot nor video", () => {
    render(<Tile base={base} camera={camera} live />);
    const snapshot = document.querySelector("img.tile-snapshot") as HTMLImageElement;
    fire(snapshot, "error");
    expect(screen.getByRole("figure")).toHaveTextContent("Waiting for a picture");
    fire(snapshot, "load");
    expect(screen.getByRole("figure")).not.toHaveTextContent("Waiting for a picture");
    fire(snapshot, "error");
    fire(videoFor("cam_sub"), "playing");
    expect(screen.getByRole("figure")).not.toHaveTextContent("Waiting for a picture");
  });

  it("rests its stream while nobody sees it, without calling the camera a problem", () => {
    const rest = vi.spyOn(Go2rtcPlayer.prototype, "rest");
    const onProblem = vi.fn();
    const { rerender } = render(<Tile base={base} camera={camera} live onProblem={onProblem} />);
    fire(videoFor("cam_sub"), "playing");
    rerender(<Tile base={base} camera={camera} live resting onProblem={onProblem} />);
    expect(rest).toHaveBeenLastCalledWith(true);
    rerender(<Tile base={base} camera={camera} live resting choice="main" onProblem={onProblem} />);
    expect(FakeSocket.open()).toEqual(["cam_sub"]);
    rerender(<Tile base={base} camera={camera} live choice="main" onProblem={onProblem} />);
    expect(rest).toHaveBeenCalledWith(false);
    expect(FakeSocket.open()).toEqual(["cam_sub", "cam"]);
    expect(onProblem).not.toHaveBeenCalledWith(true, expect.anything());
  });

  it("counts a camera as connected when its stream is ready though it rests", () => {
    const start = vi.spyOn(Go2rtcPlayer.prototype, "start");
    const onPlaying = vi.fn();
    const onProblem = vi.fn();
    render(<Tile base={base} camera={camera} live resting onPlaying={onPlaying} onProblem={onProblem} />);
    const { options } = start.mock.contexts[0] as unknown as { options: PlayerOptions };
    act(() => options.onState?.("ready"));
    expect(onPlaying).toHaveBeenCalledTimes(1);
    expect(onProblem).toHaveBeenLastCalledWith(false, true);
    expect(screen.getByRole("figure")).not.toHaveClass("is-playing");
  });

  it("loads a new snapshot only when the snapshot can be seen", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live refresh={1} />);
    const snapshot = () => document.querySelector(".tile-snapshot")?.getAttribute("src");
    expect(snapshot()).toMatch(/t=1$/);
    fire(videoFor("cam_sub"), "playing");
    rerender(<Tile base={base} camera={camera} live refresh={2} />);
    expect(snapshot()).toMatch(/t=1$/);
    rerender(<Tile base={base} camera={camera} live={false} refresh={2} />);
    expect(snapshot()).toMatch(/t=2$/);
  });

  it("stops counting a frozen picture's age once another stream takes over", () => {
    const { rerender } = render(<Tile base={base} camera={camera} live />);
    fire(videoFor("cam_sub"), "playing");
    rerender(<Tile base={base} camera={camera} live maximised />);
    act(() => vi.advanceTimersByTime(STALE_MS + STALL_CHECK_MS));
    expect(screen.getByRole("figure")).toHaveClass("is-stale");
    fire(videoFor("cam"), "playing");
    expect(videoFor("cam")).toHaveClass("is-front");
    act(() => vi.advanceTimersByTime(HANDOVER_RETIRE_MS));
    expect(screen.getByRole("figure")).not.toHaveClass("is-stale");
  });

  it("goes back to the wanted stream once its decoding failure is forgotten", () => {
    render(<Tile base={base} camera={camera} choice="main" live />);
    const main = videoFor("cam");
    Object.defineProperty(main, "error", { configurable: true, value: { code: 3 } });
    fire(main, "error");
    act(() => vi.advanceTimersByTime(retryDelay(0)));
    fire(main, "error");
    expect(screen.getByText(/showing sub stream/)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(FAILURE_MEMORY_MS));
    expect(screen.queryByText(/showing sub stream/)).not.toBeInTheDocument();
    expect(FakeSocket.open()).toContain("cam");
  });

  it("clears the problem once the other stream plays instead", () => {
    const onProblem = vi.fn();
    render(<Tile base={base} camera={camera} choice="main" live onProblem={onProblem} />);
    const main = videoFor("cam");
    Object.defineProperty(main, "error", { configurable: true, value: { code: 3 } });
    fire(main, "error");
    act(() => vi.advanceTimersByTime(retryDelay(0)));
    fire(main, "error");
    expect(screen.getByRole("figure")).not.toHaveTextContent("Can't play this stream");
    Object.defineProperty(main, "error", { configurable: true, value: null });
    fire(videoFor("cam_sub"), "playing");
    expect(onProblem).toHaveBeenLastCalledWith(false, true);
  });

  it("keeps reporting a stream it can't play as a problem while it tries again", () => {
    const start = vi.spyOn(Go2rtcPlayer.prototype, "start");
    const onProblem = vi.fn();
    render(<Tile base={base} camera={{ ...camera, subStream: "cam" }} live resting onProblem={onProblem} />);
    const { options } = start.mock.contexts[0] as unknown as { options: PlayerOptions };
    act(() => options.onState?.("failed"));
    expect(onProblem).toHaveBeenLastCalledWith(true, false);
    onProblem.mockClear();
    act(() => options.onState?.("connecting"));
    act(() => options.onState?.("ready"));
    expect(onProblem).not.toHaveBeenCalled();
    act(() => options.onState?.("playing"));
    expect(onProblem).toHaveBeenLastCalledWith(false, true);
  });
});
