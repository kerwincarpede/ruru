import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetPlayback } from "./playbackLog";
import {
  CATCH_UP_EVERY_MS,
  DECODE_FAILURES,
  FAILURE_MEMORY_MS,
  Go2rtcPlayer,
  KEEP_S,
  MAX_PENDING_BYTES,
  MIN_LAG_S,
  OVERRUN_MS,
  OVERRUN_S,
  HOLD_LIMIT_MS,
  HOLD_MS,
  LATE_SAMPLES,
  RESERVE_S,
  RETRY_MAX_MS,
  SAMPLE_WAIT_MS,
  STALE_MS,
  STALL_CHECK_MS,
  STALL_MS,
  UNDERRUN_MS,
  UNDERRUN_S,
  WEBRTC_TIMEOUT_MS,
  forgetFailures,
  isUndecodable,
  playsAnyVideo,
  retryDelay,
  supportedMseCodecs,
  targetLag,
  type PlayerState,
} from "./player";
import { parseFragment } from "./fmp4";
import { SCOUT_MS, SPREAD_MS } from "./recovery";
import { SAMPLE_MS } from "./sampling";
import { SPS_SUB, fragment, initSegment } from "../test/fmp4";

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  message(data: unknown) {
    this.onmessage?.({ data });
  }
  sentMessages() {
    return this.sent.map((text) => JSON.parse(text) as { type: string; value: string });
  }
}

class FakePeer {
  static all: FakePeer[] = [];
  connectionState = "new";
  inbound: { framesDecoded: number; framesDropped?: number } | null = null;
  transceivers: string[] = [];
  remote: unknown = null;
  candidates: unknown[] = [];
  closed = false;
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null;
  onicecandidate: ((event: { candidate: { candidate: string } | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor() {
    FakePeer.all.push(this);
  }
  addTransceiver(kind: string) {
    this.transceivers.push(kind);
  }
  async createOffer() {
    return { type: "offer", sdp: "v=0 offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription(description: unknown) {
    this.remote = description;
  }
  async addIceCandidate(candidate: unknown) {
    this.candidates.push(candidate);
  }
  close() {
    this.closed = true;
  }
  state(state: string) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

class FakeBuffer extends EventTarget {
  updating = false;
  mode = "";
  appended: ArrayBuffer[] = [];
  removed: [number, number][] = [];
  appendBuffer(data: ArrayBuffer) {
    this.appended.push(data);
  }
  remove(start: number, end: number) {
    this.removed.push([start, end]);
  }
}

class StatsPeer extends FakePeer {
  async getStats() {
    const report = new Map<string, unknown>([["audio", { type: "inbound-rtp", kind: "audio", framesDecoded: 0 }]]);
    if (this.inbound) report.set("video", { type: "inbound-rtp", kind: "video", ...this.inbound });
    return report;
  }
}

class FakeMediaSource extends EventTarget {
  static supported = (type: string) => type.includes("avc1");
  static isTypeSupported(type: string) {
    return FakeMediaSource.supported(type);
  }
  static last: FakeMediaSource | null = null;
  readyState = "closed";
  duration = NaN;
  buffers: { type: string; buffer: FakeBuffer }[] = [];
  constructor() {
    super();
    FakeMediaSource.last = this;
  }
  addSourceBuffer(type: string) {
    const buffer = new FakeBuffer();
    this.buffers.push({ type, buffer });
    return buffer;
  }
  open() {
    this.readyState = "open";
    this.dispatchEvent(new Event("sourceopen"));
  }
}

type TestVideo = HTMLVideoElement & { ready: number; paused: boolean };

function video(): TestVideo {
  const element = document.createElement("video") as TestVideo;
  element.play = vi.fn(() => {
    element.paused = false;
    return Promise.resolve();
  });
  element.pause = vi.fn();
  element.ready = 4;
  Object.defineProperty(element, "readyState", { get: () => element.ready });
  Object.defineProperty(element, "paused", { configurable: true, writable: true, value: false });
  return element;
}

function countFrames(element: HTMLVideoElement, frames: () => number) {
  element.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames(), droppedVideoFrames: 0 }) as VideoPlaybackQuality;
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("retryDelay", () => {
  it("doubles from one second up to the maximum", () => {
    expect([0, 1, 2, 3].map(retryDelay)).toEqual([1000, 2000, 4000, 8000]);
    expect(retryDelay(20)).toBe(RETRY_MAX_MS);
  });
});

describe("supportedMseCodecs", () => {
  it("lists only the codecs the webview can play", () => {
    expect(supportedMseCodecs((type) => type.includes("avc1"))).toBe("avc1.640029,avc1.64002A,avc1.640033");
    expect(supportedMseCodecs(() => false)).toBe("");
  });
});

describe("Go2rtcPlayer", () => {
  let states: PlayerState[];
  const players: Go2rtcPlayer[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    FakeSocket.all = [];
    FakePeer.all = [];
    FakeMediaSource.last = null;
    forgetFailures();
    states = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal(
      "MediaStream",
      class {
        tracks: unknown[] = [];
        addTrack(track: unknown) {
          this.tracks.push(track);
        }
      },
    );
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:source", revokeObjectURL: vi.fn() }));
  });

  afterEach(() => {
    for (const player of players.splice(0)) player.stop();
    forgetPlayback();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const make = (element = video()) => {
    const player = new Go2rtcPlayer({ base: "https://frigate.test", stream: "garage_sub", video: element, onState: (s) => states.push(s) });
    players.push(player);
    return player;
  };

  it("negotiates WebRTC over go2rtc's WebSocket and plays the track", async () => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    const element = video();
    const player = make(element);
    player.start();
    player.start();
    expect(FakeSocket.all).toHaveLength(1);
    const socket = FakeSocket.all[0];
    expect(socket.url).toBe("wss://frigate.test/live/webrtc/api/ws?src=garage_sub");
    const peer = FakePeer.all[0];
    expect(peer.transceivers).toEqual(["video"]);

    socket.open();
    await flush();
    expect(socket.sentMessages()).toEqual([{ type: "webrtc/offer", value: "v=0 offer" }]);

    socket.message(JSON.stringify({ type: "webrtc/answer", value: "v=0 answer" }));
    socket.message(JSON.stringify({ type: "webrtc/candidate", value: "candidate:1" }));
    socket.message(JSON.stringify({ type: "webrtc/candidate", value: "" }));
    socket.message("not json");
    socket.message(new ArrayBuffer(1));
    await flush();
    expect(peer.remote).toEqual({ type: "answer", sdp: "v=0 answer" });
    expect(peer.candidates).toEqual([{ candidate: "candidate:1", sdpMid: "0" }]);

    peer.onicecandidate?.({ candidate: { candidate: "candidate:2" } });
    peer.onicecandidate?.({ candidate: null });
    expect(socket.sentMessages().slice(1)).toEqual([
      { type: "webrtc/candidate", value: "candidate:2" },
      { type: "webrtc/candidate", value: "" },
    ]);

    const videoTrack = { kind: "video" };
    const audioTrack = { kind: "audio" };
    peer.ontrack?.({ streams: [], track: videoTrack });
    const media = element.srcObject as unknown as { tracks: unknown[] };
    peer.ontrack?.({ streams: [], track: audioTrack });
    expect(element.srcObject).toBe(media);
    expect(media.tracks).toEqual([videoTrack, audioTrack]);
    peer.state("connected");
    expect(states).toEqual(["connecting"]);
    element.dispatchEvent(new Event("playing"));
    expect(states).toEqual(["connecting", "playing"]);

    for (let i = 1; i <= 10; i++) {
      element.currentTime = i;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    socket.onclose?.();
    expect(FakeSocket.all).toHaveLength(1);

    player.stop();
    expect(socket.closed).toBe(true);
    expect(peer.closed).toBe(true);
    expect(element.srcObject).toBeNull();
  });

  it("reconnects with backoff after a connected WebRTC stream drops", () => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    const player = make();
    player.start();
    FakePeer.all[0].state("connected");
    FakePeer.all[0].state("failed");
    expect(states[states.length - 1]).toBe("retrying");
    vi.advanceTimersByTime(999);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    expect(FakeSocket.all[1].url).toContain("/live/webrtc/");
    player.stop();
  });

  it("falls back to MSE when WebRTC does not connect in time", () => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const player = make();
    player.start();
    vi.advanceTimersByTime(WEBRTC_TIMEOUT_MS);
    expect(FakePeer.all[0].closed).toBe(true);
    expect(FakeSocket.all[1].url).toBe("wss://frigate.test/live/mse/api/ws?src=garage_sub");
    FakeSocket.all[1].onclose?.();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all[2].url).toContain("/live/mse/");
    expect(FakePeer.all).toHaveLength(1);
    player.stop();
  });

  it("falls back to MSE when go2rtc reports an error or closes before connecting", () => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const first = make();
    first.start();
    FakeSocket.all[0].message(JSON.stringify({ type: "error", value: "no stream" }));
    expect(FakeSocket.all[1].url).toContain("/live/mse/");
    first.stop();

    const second = make();
    second.start();
    expect(FakeSocket.all[2].url).toContain("/live/webrtc/");
    FakeSocket.all[2].onclose?.();
    expect(FakeSocket.all[3].url).toContain("/live/mse/");
    second.stop();

    forgetFailures();
    const third = make();
    third.start();
    FakePeer.all[2].state("failed");
    expect(FakeSocket.all[5].url).toContain("/live/mse/");
    third.stop();
  });

  it("remembers a server whose WebRTC did not connect, for a while", () => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const first = make();
    first.start();
    vi.advanceTimersByTime(WEBRTC_TIMEOUT_MS);
    first.stop();

    const second = make();
    second.start();
    expect(FakeSocket.all[FakeSocket.all.length - 1]?.url).toContain("/live/mse/");
    expect(second.connection().fallback).toBe(true);
    second.stop();
    const other = new Go2rtcPlayer({ base: "https://other.test", stream: "garage_sub", video: video() });
    other.start();
    expect(FakeSocket.all[FakeSocket.all.length - 1]?.url).toContain("/live/webrtc/");
    other.stop();

    vi.advanceTimersByTime(FAILURE_MEMORY_MS);
    const third = make();
    third.start();
    expect(FakeSocket.all[FakeSocket.all.length - 1]?.url).toBe("wss://frigate.test/live/webrtc/api/ws?src=garage_sub");
    expect(third.connection().fallback).toBe(false);
    third.stop();
  });

  it("keeps a WebRTC tile whose connection decodes frames, though the element counts none", async () => {
    vi.stubGlobal("RTCPeerConnection", StatsPeer);
    const element = video();
    countFrames(element, () => 0);
    const player = make(element);
    player.start();
    const peer = FakePeer.all[0];
    peer.state("connected");
    element.dispatchEvent(new Event("playing"));
    expect(states).toEqual(["connecting", "playing"]);
    for (let i = 1; i <= 20; i++) {
      peer.inbound = { framesDecoded: i * 12, framesDropped: 1 };
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
    }
    expect(FakeSocket.all).toHaveLength(1);
    expect(states).toEqual(["connecting", "playing"]);
    expect(await player.frames()).toEqual({ shown: 240, dropped: 1 });

    await vi.advanceTimersByTimeAsync(STALE_MS);
    expect(states[states.length - 1]).toBe("stalled");
    peer.inbound = { framesDecoded: 250 };
    await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
    expect(states[states.length - 1]).toBe("playing");
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(states[states.length - 1]).toBe("retrying");
    player.stop();
  });

  it("counts the play position for WebRTC when the connection has no video stats", async () => {
    vi.stubGlobal("RTCPeerConnection", StatsPeer);
    const element = video();
    const player = make(element);
    player.start();
    FakePeer.all[0].state("connected");
    for (let i = 1; i <= 8; i++) {
      element.currentTime = i;
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
    }
    expect(states).toEqual(["connecting", "playing"]);
    expect(FakeSocket.all).toHaveLength(1);
    player.stop();
  });

  it("gives up without asking Frigate when the webview can play no codec", () => {
    vi.stubGlobal("MediaSource", class extends FakeMediaSource {
      static isTypeSupported() {
        return false;
      }
    });
    const player = make();
    player.start();
    expect(playsAnyVideo()).toBe(false);
    expect(states).toEqual(["connecting", "failed"]);
    expect(FakeSocket.all).toHaveLength(0);
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(false);
    player.stop();
  });

  it("gives up on a stream the webview keeps failing to decode", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    const player = make(element);
    player.start();
    let error: { code: number } | null = { code: 3 };
    Object.defineProperty(element, "error", { get: () => error });
    for (let i = 1; i < DECODE_FAILURES; i++) {
      element.dispatchEvent(new Event("error"));
      expect(states[states.length - 1]).toBe("retrying");
      vi.advanceTimersByTime(retryDelay(i - 1));
    }
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(false);
    element.dispatchEvent(new Event("error"));
    expect(states[states.length - 1]).toBe("failed");
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(true);
    expect(isUndecodable("https://frigate.test", "garage")).toBe(false);
    const sockets = FakeSocket.all.length;
    vi.advanceTimersByTime(RETRY_MAX_MS * 2);
    expect(FakeSocket.all).toHaveLength(sockets);

    error = { code: 2 };
    states = [];
    player.start();
    for (let i = 0; i <= DECODE_FAILURES; i++) {
      element.dispatchEvent(new Event("error"));
      vi.advanceTimersByTime(RETRY_MAX_MS);
    }
    expect(states).not.toContain("failed");
    vi.advanceTimersByTime(FAILURE_MEMORY_MS);
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(false);
    player.stop();
  });

  it.each(["video:H265, audio:AAC => video:H264", "H265, AAC => H264"])("gives up on a stream that go2rtc refuses for its codec, after asking over MSE too: %s", (codecs) => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const player = make();
    player.start();
    FakeSocket.all[0].message(JSON.stringify({ type: "error", value: `webrtc/offer: streams: codecs not matched: ${codecs}` }));
    expect(states).not.toContain("failed");
    expect(FakeSocket.all[1].url).toContain("/live/mse/");
    FakeSocket.all[1].message(JSON.stringify({ type: "error", value: `mse: streams: codecs not matched: ${codecs}` }));
    expect(states[states.length - 1]).toBe("failed");
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(true);
    vi.advanceTimersByTime(RETRY_MAX_MS * 2);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it.each([
    "mse: streams: dial tcp 192.0.2.7:554: i/o timeout",
    "mse: streams: wrong response on DESCRIBE",
    "mse: streams: unknown error",
    "mse: streams: codecs not matched: audio:PCMA => video:H264",
    "mse: streams: codecs not matched: PCMA => H264",
  ])("tries again after an error that can pass: %s", (value) => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    make().start();
    FakeSocket.all[0].message(JSON.stringify({ type: "error", value }));
    expect(states[states.length - 1]).toBe("retrying");
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(false);
    vi.advanceTimersByTime(retryDelay(0));
    expect(FakeSocket.all).toHaveLength(2);
  });

  it.each([
    ["NotSupportedError", "failed"],
    ["InvalidStateError", "retrying"],
  ])("answers a %s for the stream's type with %s", (name, state) => {
    vi.stubGlobal("MediaSource", class extends FakeMediaSource {
      addSourceBuffer(): FakeBuffer {
        throw new DOMException("no", name);
      }
    });
    make().start();
    FakeMediaSource.last?.open();
    FakeSocket.all[0].message(JSON.stringify({ type: "mse", value: 'video/mp4; codecs="hvc1.1.6.L153.B0"' }));
    expect(states[states.length - 1]).toBe(state);
    expect(isUndecodable("https://frigate.test", "garage_sub")).toBe(state === "failed");
  });

  it("starts counting decode errors again after a frame shows", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    const player = make(element);
    player.start();
    Object.defineProperty(element, "error", { get: () => ({ code: 3 }) });
    for (let i = 0; i < DECODE_FAILURES * 2; i++) {
      element.dispatchEvent(new Event("playing"));
      element.dispatchEvent(new Event("error"));
      vi.advanceTimersByTime(retryDelay(0));
    }
    expect(states).not.toContain("failed");
    player.stop();
  });

  it("plays fMP4 over MSE, appending data in order", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    const player = make(element);
    player.start();
    const socket = FakeSocket.all[0];
    expect(socket.binaryType).toBe("arraybuffer");
    expect(element.getAttribute("src")).toBe("blob:source");
    socket.open();
    expect(socket.sentMessages()).toEqual([{ type: "mse", value: "avc1.640029,avc1.64002A,avc1.640033" }]);

    const source = FakeMediaSource.last as FakeMediaSource;
    socket.message(JSON.stringify({ type: "mse", value: 'video/mp4; codecs="avc1.640029"' }));
    expect(source.duration).toBe(NaN);
    const chunk = new ArrayBuffer(4);
    socket.message(chunk);
    expect(states).toEqual(["connecting"]);
    element.dispatchEvent(new Event("playing"));
    expect(states).toEqual(["connecting", "playing"]);
    source.open();
    const { type, buffer } = source.buffers[0];
    expect(type).toBe('video/mp4; codecs="avc1.640029"');
    expect(source.duration).toBe(Infinity);
    expect(buffer.appended).toEqual([chunk]);

    buffer.updating = true;
    const later = new ArrayBuffer(2);
    socket.message(later);
    expect(buffer.appended).toHaveLength(1);
    buffer.updating = false;
    buffer.dispatchEvent(new Event("updateend"));
    expect(buffer.appended).toEqual([chunk, later]);

    socket.message(JSON.stringify({ type: "error", value: "gone" }));
    expect(states[states.length - 1]).toBe("retrying");
    player.stop();
    vi.advanceTimersByTime(RETRY_MAX_MS);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("shows an MSE stream whose picture stops moving as stalled, then reconnects it", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    const player = make(element);
    player.start();
    expect(player.lastFrameAt()).toBeUndefined();
    element.dispatchEvent(new Event("playing"));
    element.currentTime = 1;
    vi.advanceTimersByTime(STALL_CHECK_MS);
    const movedAt = player.lastFrameAt();
    expect(movedAt).toBe(Date.now());
    vi.advanceTimersByTime(STALE_MS);
    expect(states[states.length - 1]).toBe("stalled");
    vi.advanceTimersByTime(STALL_MS - STALL_CHECK_MS - STALE_MS);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(STALL_CHECK_MS);
    expect(states[states.length - 1]).toBe("retrying");
    expect(player.lastFrameAt()).toBe(movedAt);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    player.stop();
  });

  it("reconnects an MSE stream that sends bytes but never plays", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const player = make();
    player.start();
    FakeSocket.all[0].open();
    FakeSocket.all[0].message(new ArrayBuffer(4));
    vi.advanceTimersByTime(STALL_MS);
    expect(states).toEqual(["connecting", "retrying"]);
    player.stop();
  });

  it("counts decoded frames when the webview reports them, through counter resets", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    let frames = 0;
    countFrames(element, () => frames);
    const player = make(element);
    player.start();
    for (let i = 0; i < 20; i++) {
      frames = i % 4 === 3 ? 2 : frames + 10;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    expect(FakeSocket.all).toHaveLength(1);
    expect(states).toEqual(["connecting", "playing"]);
    player.stop();
  });

  it("reconnects a stream that buffers and moves on without decoding a frame", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    element.getVideoPlaybackQuality = () => ({ totalVideoFrames: element.currentTime * 25, droppedVideoFrames: element.currentTime * 25 }) as VideoPlaybackQuality;
    const player = make(element);
    player.start();
    element.dispatchEvent(new Event("playing"));
    for (let i = 1; i <= STALL_MS / STALL_CHECK_MS; i++) {
      element.currentTime = i;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    expect(states).toEqual(["connecting", "retrying"]);
    player.stop();
  });

  it("reconnects when the element has no current picture for the stall window", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    element.ready = 1;
    const player = make(element);
    player.start();
    for (let i = 1; i <= STALL_MS / STALL_CHECK_MS; i++) {
      element.currentTime = i;
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    expect(states).toEqual(["connecting", "retrying"]);
    player.stop();
  });

  it("shows playing only once a frame is decoded", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    let frames = 0;
    countFrames(element, () => frames);
    const player = make(element);
    player.start();
    element.dispatchEvent(new Event("playing"));
    expect(states).toEqual(["connecting"]);
    frames = 3;
    vi.advanceTimersByTime(STALL_CHECK_MS);
    expect(states).toEqual(["connecting", "playing"]);
    player.stop();
  });

  it("waits for requestVideoFrameCallback where the webview has it", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    element.cancelVideoFrameCallback = vi.fn();
    let frame: (() => void) | null = null;
    element.requestVideoFrameCallback = (callback) => {
      frame = callback as unknown as () => void;
      return 1;
    };
    const player = make(element);
    player.start();
    element.dispatchEvent(new Event("playing"));
    expect(states).toEqual(["connecting"]);
    (frame as unknown as () => void)();
    expect(states).toEqual(["connecting", "playing"]);
    player.stop();
  });

  function mse(element: TestVideo, range: () => { start: number; end: number }) {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    Object.defineProperty(element, "buffered", {
      get: () => ({ length: 1, start: () => range().start, end: () => range().end }),
    });
    const player = make(element);
    player.start();
    const socket = FakeSocket.all[FakeSocket.all.length - 1];
    const source = FakeMediaSource.last as FakeMediaSource;
    source.open();
    socket.message(JSON.stringify({ type: "mse", value: 'video/mp4; codecs="avc1.640029"' }));
    const { buffer } = source.buffers[0];
    return { player, socket, update: () => buffer.dispatchEvent(new Event("updateend")), buffer };
  }

  it("reconnects at the live edge when a stalled MSE buffer exceeds its pending byte budget", () => {
    const element = video();
    const { player, socket, buffer, update } = mse(element, () => ({ start: 0, end: 0 }));
    const chunk = new ArrayBuffer(MAX_PENDING_BYTES);
    socket.message(chunk);
    buffer.updating = true;
    socket.message(chunk);
    expect(socket.closed).toBe(false);
    socket.message(new ArrayBuffer(1));
    expect(socket.closed).toBe(true);
    expect(states[states.length - 1]).toBe("retrying");
    buffer.updating = false;
    update();
    expect(buffer.appended).toHaveLength(1);
    vi.advanceTimersByTime(retryDelay(0));
    const nextSource = FakeMediaSource.last!;
    nextSource.open();
    const next = FakeSocket.all[1];
    next.message(JSON.stringify({ type: "mse", value: "video/mp4" }));
    const fresh = new ArrayBuffer(4);
    next.message(fresh);
    expect(nextSource.buffers[0].buffer.appended).toEqual([fresh]);
    player.stop();
  });

  it("cancels its pending frame callback when a player stops", () => {
    const element = video();
    element.requestVideoFrameCallback = vi.fn(() => 1);
    element.cancelVideoFrameCallback = vi.fn();
    const { player } = mse(element, () => ({ start: 0, end: 0 }));
    element.dispatchEvent(new Event("playing"));
    element.dispatchEvent(new Event("playing"));
    player.stop();
    expect(element.requestVideoFrameCallback).toHaveBeenCalledTimes(1);
    expect(element.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
  });

  function stream(socket: FakeSocket, count: number, interval = 1 / 15, from = 0, sps: number[] | null = SPS_SUB) {
    if (from === 0) socket.message(initSegment(90000, sps));
    for (let i = 0; i < count; i++) socket.message(fragment(Math.round((from + i * interval) * 90000)));
  }

  const SUB_TARGET = targetLag(8, 1 / 15);

  it("sets each stream's distance behind from its decoder's hold-back and frame rate", () => {
    expect(targetLag(4, 0.04)).toBe(MIN_LAG_S);
    expect(targetLag(8, 1 / 15)).toBeCloseTo(8 / 15 + RESERVE_S);
    expect(targetLag(5, 0.2)).toBeCloseTo(1 + RESERVE_S);
    expect(targetLag(16, undefined)).toBe(MIN_LAG_S);
  });

  it("starts once it is as far behind as the stream needs, without the webview's autoplay", () => {
    const element = video();
    let range = { start: 0, end: 0.2 };
    const { player, socket, update } = mse(element, () => range);
    expect(element.autoplay).toBe(false);
    element.paused = true;
    socket.message(initSegment(90000));
    socket.message(fragment(0));
    range = { start: 0, end: 3 };
    update();
    expect(element.play).not.toHaveBeenCalled();
    stream(socket, 4, 1 / 15, 1 / 15);
    expect(player.connection().target).toBeCloseTo(SUB_TARGET);
    range = { start: 0, end: SUB_TARGET - 0.05 };
    update();
    expect(element.play).not.toHaveBeenCalled();
    range = { start: 0, end: SUB_TARGET + 0.05 };
    update();
    expect(element.play).toHaveBeenCalledTimes(1);
    expect(element.currentTime).toBe(0);
    expect(player.lag()).toBeCloseTo(SUB_TARGET + 0.05);
    expect(element.playbackRate).toBe(1);
    player.stop();
    expect(player.lag()).toBeUndefined();
    expect(player.connection().target).toBeUndefined();
  });

  it("starts at its place when a connection arrives with more video, or away from 0", () => {
    const element = video();
    let range = { start: 0, end: 4 };
    const { player, socket, update } = mse(element, () => range);
    stream(socket, 6);
    update();
    expect(element.currentTime).toBeCloseTo(4 - SUB_TARGET);
    expect(element.play).toHaveBeenCalledTimes(1);
    player.stop();

    const later = video();
    range = { start: 50, end: 50 + SUB_TARGET };
    const second = mse(later, () => range);
    stream(second.socket, 6);
    second.update();
    expect(later.currentTime).toBeCloseTo(50);
    second.player.stop();
  });

  it("plays a stream that says nothing about itself a second behind", () => {
    const element = video();
    let range = { start: 0, end: MIN_LAG_S - 0.1 };
    const { player, socket, update } = mse(element, () => range);
    element.paused = true;
    socket.message(new ArrayBuffer(4));
    update();
    expect(element.play).not.toHaveBeenCalled();
    range = { start: 0, end: MIN_LAG_S };
    update();
    expect(element.play).toHaveBeenCalledTimes(1);
    expect(player.connection().target).toBe(MIN_LAG_S);
    player.stop();
  });

  it("assumes the largest hold-back for a codec it cannot read", () => {
    const element = video();
    const { player, socket } = mse(element, () => ({ start: 0, end: 0 }));
    stream(socket, 5, 0.04, 0, null);
    expect(player.connection().target).toBeCloseTo(targetLag(16, 0.04));
    player.stop();
  });

  it("skips forward only when it stays well behind, and at once when the video is gone", () => {
    const element = video();
    element.paused = true;
    let range = { start: 0, end: 2 };
    const { player, socket, update } = mse(element, () => range);
    stream(socket, 6);
    element.currentTime = 2 - SUB_TARGET;
    update();
    range = { start: 0, end: 2 + OVERRUN_S + 0.1 };
    update();
    vi.advanceTimersByTime(OVERRUN_MS - 100);
    range = { start: 0, end: 2.1 };
    update();
    expect(element.currentTime).toBeCloseTo(2 - SUB_TARGET);
    range = { start: 0, end: 3 };
    update();
    vi.advanceTimersByTime(OVERRUN_MS);
    update();
    expect(element.currentTime).toBeCloseTo(3 - SUB_TARGET);
    expect(element.pause).not.toHaveBeenCalled();
    Object.defineProperty(element, "seeking", { configurable: true, value: true });
    range = { start: 0, end: 30 };
    update();
    expect(element.currentTime).toBeCloseTo(3 - SUB_TARGET);
    Object.defineProperty(element, "seeking", { configurable: true, value: false });
    update();
    expect(element.currentTime).toBeCloseTo(30 - SUB_TARGET);
    expect(element.playbackRate).toBe(1);
    player.stop();
  });

  it("waits to get back to its target when it stays too close, as after the network stalls", () => {
    const element = video();
    element.paused = true;
    let range = { start: 0, end: 2 };
    const { player, socket, update } = mse(element, () => range);
    stream(socket, 6);
    element.currentTime = 2 - SUB_TARGET;
    update();
    expect(element.play).toHaveBeenCalledTimes(1);
    element.currentTime = 2 - SUB_TARGET + UNDERRUN_S + 0.05;
    update();
    vi.advanceTimersByTime(UNDERRUN_MS - 100);
    element.currentTime = 2 - SUB_TARGET;
    update();
    expect(element.pause).not.toHaveBeenCalled();
    element.currentTime = 2 - SUB_TARGET + UNDERRUN_S + 0.05;
    update();
    vi.advanceTimersByTime(UNDERRUN_MS);
    update();
    expect(element.pause).toHaveBeenCalledTimes(1);
    element.paused = true;
    range = { start: 0, end: 2.2 };
    update();
    expect(element.play).toHaveBeenCalledTimes(1);
    range = { start: 0, end: element.currentTime + SUB_TARGET };
    update();
    expect(element.play).toHaveBeenCalledTimes(2);
    expect(element.currentTime).toBeCloseTo(2 - SUB_TARGET + UNDERRUN_S + 0.05);
    player.stop();
  });

  it("carries on when the webview pauses at the live edge by itself", () => {
    const element = video();
    element.paused = true;
    const { player, socket, update } = mse(element, () => ({ start: 0, end: 2 }));
    stream(socket, 6);
    element.currentTime = 2 - SUB_TARGET;
    update();
    element.paused = true;
    update();
    expect(element.play).toHaveBeenCalledTimes(2);
    player.stop();
  });

  it("trims old video, keeping enough to skip back to the target", () => {
    const element = video();
    element.paused = true;
    let range = { start: 0, end: 3 };
    const { player, socket, update, buffer } = mse(element, () => range);
    stream(socket, 6);
    element.currentTime = 3 - SUB_TARGET;
    update();
    expect(buffer.removed).toEqual([]);
    range = { start: 0, end: KEEP_S + 2 };
    element.currentTime = KEEP_S + 2 - SUB_TARGET;
    update();
    expect(buffer.removed).toEqual([[0, 2]]);
    buffer.remove = () => {
      throw new Error("busy");
    };
    expect(update).not.toThrow();
    player.stop();
  });

  function counted() {
    const element = video();
    element.paused = true;
    const callbacks: ((now: number, frame?: Partial<VideoFrameCallbackMetadata>) => void)[] = [];
    element.requestVideoFrameCallback = vi.fn((callback) => callbacks.push(callback as never));
    element.cancelVideoFrameCallback = vi.fn();
    countFrames(element, () => 7);
    let range = { start: 0, end: 2 };
    const made = mse(element, () => range);
    const shown = async (presentedFrames: number | undefined, mediaTime?: number) => {
      const frames = made.player.frames();
      callbacks[callbacks.length - 1](0, { presentedFrames, mediaTime });
      return await frames;
    };
    return { ...made, element, callbacks, shown, setRange: (next: typeof range) => (range = next) };
  }

  it("counts the frames whose turn came without the screen showing them, from one sample to the next", async () => {
    const { player, socket, update, element, callbacks, shown, setRange } = counted();
    expect(await player.frames()).toEqual({ shown: 7, dropped: 0 });
    socket.message(initSegment(90000));
    socket.message(fragment(0));
    socket.message(fragment(90));
    stream(socket, 9, 1 / 15, 1 / 15);
    update();
    expect(await shown(2, 1 / 15)).toEqual({ shown: 2, dropped: 0 });
    expect(await shown(3, 3 / 15)).toEqual({ shown: 3, dropped: 1 });
    expect(await shown(5, 5 / 15)).toEqual({ shown: 5, dropped: 1 });
    expect(await shown(1, 6 / 15)).toEqual({ shown: 6, dropped: 1 });
    expect(await shown(0, 7 / 15)).toEqual({ shown: 7, dropped: 1 });
    expect(await shown(undefined, 8 / 15)).toEqual({ shown: 8, dropped: 1 });
    element.currentTime = 8 / 15;
    setRange({ start: 0, end: 30 });
    vi.advanceTimersByTime(HOLD_MS);
    stream(socket, 2, 1 / 15, 28);
    update();
    expect(element.currentTime).toBeCloseTo(30 - SUB_TARGET);
    expect(await shown(1, 28)).toEqual({ shown: 9, dropped: 1 });
    expect(await shown(2, 28 + 1 / 15)).toEqual({ shown: 10, dropped: 1 });
    expect(await shown(3)).toEqual({ shown: 11, dropped: 1 });
    player.stop();
    callbacks[callbacks.length - 1](0, { presentedFrames: 4, mediaTime: 29 });
  });

  it("skips to its place when it keeps missing most frames though its distance looks right, but not again at once", async () => {
    const { player, socket, update, element, shown, setRange } = counted();
    let count = 1;
    let from = 0;
    countFrames(element, () => count);
    const live = () => {
      setRange({ start: 0, end: from + SUB_TARGET + 0.05 });
      element.currentTime = from;
    };
    const play = async (frames: number) => {
      stream(socket, 15, 1 / 15, from + 1);
      from++;
      live();
      count += frames;
      await shown(count, from);
    };
    stream(socket, 15);
    live();
    update();
    await shown(count, 0);
    const place = () => from + 0.05;

    await play(15);
    for (let i = 1; i < LATE_SAMPLES; i++) await play(1);
    await play(15);
    for (let i = 1; i < LATE_SAMPLES; i++) await play(1);
    expect(element.currentTime).toBe(from);
    await play(1);
    expect(element.currentTime).toBeCloseTo(place());

    await play(15);
    for (let passed = 0; passed < CATCH_UP_EVERY_MS; passed += STALL_CHECK_MS) {
      await play(1);
      expect(element.currentTime).toBe(from);
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    await play(1);
    expect(element.currentTime).toBeCloseTo(place());
    player.stop();
  });

  it("asks for a frame only now and then, and stops asking when none comes", async () => {
    const { player, socket, update, element } = counted();
    const asked = () => vi.mocked(element.requestVideoFrameCallback).mock.calls.length;
    vi.advanceTimersByTime(SAMPLE_MS);
    expect(asked()).toBe(0);
    stream(socket, 6);
    update();
    vi.advanceTimersByTime(SAMPLE_MS);
    expect(asked()).toBe(1);
    const frames = player.frames();
    expect(asked()).toBe(1);
    vi.advanceTimersByTime(SAMPLE_WAIT_MS);
    expect(element.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
    expect(await frames).toEqual({ shown: 7, dropped: 0 });
    player.stop();
    vi.advanceTimersByTime(SAMPLE_MS);
    expect(asked()).toBe(1);
  });

  const FPS = 25;
  function gop(socket: FakeSocket, from: number, seconds: number) {
    for (let i = 0; i < seconds * FPS; i++) socket.message(fragment(Math.round((from + i / FPS) * 90000), 1, i === 0));
  }
  const bytes = (seconds: number) => fragment(0, 1, true).byteLength * seconds * FPS;

  function playing() {
    const element = video();
    element.paused = true;
    element.pause = vi.fn(() => void (element.paused = true));
    let range = { start: 0, end: 2 };
    const made = mse(element, () => range);
    made.socket.message(initSegment(90000));
    gop(made.socket, 0, 2);
    made.update();
    element.dispatchEvent(new Event("playing"));
    expect(states[states.length - 1]).toBe("playing");
    return { ...made, element, setRange: (next: typeof range) => (range = next) };
  }

  it("joins the frames of a tenth of a second into one append once it plays", () => {
    const { player, socket, buffer, update } = playing();
    const before = buffer.appended.length;
    const send = (index: number) => {
      vi.advanceTimersByTime(1000 / FPS);
      socket.message(fragment(Math.round((2 + index / FPS) * 90000), 1, false));
      update();
    };
    for (let i = 0; i < 12; i++) send(i);
    expect(buffer.appended.length - before).toBe(4);
    expect(buffer.appended.slice(before).reduce((sum, chunk) => sum + chunk.byteLength, 0)).toBe(bytes(12 / FPS));
    player.stop();
  });

  it("pauses while resting, stays connected and healthy, and returns to live from a keyframe", () => {
    const { player, socket, buffer, update, element, setRange } = playing();
    vi.advanceTimersByTime(HOLD_MS);
    socket.message(fragment(180000, 1, false));
    const before = buffer.appended.length;
    player.rest(true);
    player.rest(true);
    expect(element.pause).toHaveBeenCalledTimes(1);
    for (let from = 4; from < 40; from += 2) {
      gop(socket, from, 2);
      update();
      vi.advanceTimersByTime(STALL_CHECK_MS);
    }
    expect(buffer.appended).toHaveLength(before);
    expect(element.paused).toBe(true);
    expect(FakeSocket.all).toHaveLength(1);
    expect(states[states.length - 1]).toBe("playing");

    player.rest(false);
    expect(buffer.appended).toHaveLength(before + 1);
    expect(buffer.appended[before].byteLength).toBe(bytes(4));
    setRange({ start: 0, end: 40 });
    update();
    expect(element.currentTime).toBeCloseTo(40 - targetLag(8, 1 / FPS));
    expect(element.paused).toBe(false);
    player.stop();
  });

  it("carries on without a jump after a rest too short to fall behind", () => {
    const { player, element, update } = playing();
    const at = element.currentTime;
    player.rest(true);
    player.rest(false);
    update();
    expect(element.currentTime).toBe(at);
    expect(element.paused).toBe(false);
    player.stop();
  });

  it("notices a stream that dies while it rests, and is ready again without playing", () => {
    const { player, socket } = playing();
    player.rest(true);
    vi.advanceTimersByTime(STALE_MS + STALL_CHECK_MS);
    expect(states[states.length - 1]).toBe("stalled");
    gop(socket, 2, 2);
    vi.advanceTimersByTime(STALL_CHECK_MS);
    expect(states[states.length - 1]).toBe("playing");
    vi.advanceTimersByTime(STALL_MS);
    expect(states[states.length - 1]).toBe("retrying");
    vi.advanceTimersByTime(retryDelay(0));
    const next = FakeSocket.all[1];
    (FakeMediaSource.last as FakeMediaSource).open();
    next.message(JSON.stringify({ type: "mse", value: "video/mp4" }));
    next.message(initSegment(90000));
    gop(next, 0, 2);
    expect(states[states.length - 1]).toBe("ready");
    vi.advanceTimersByTime(STALE_MS + STALL_CHECK_MS);
    expect(states[states.length - 1]).toBe("stalled");
    gop(next, 2, 2);
    vi.advanceTimersByTime(STALL_CHECK_MS);
    expect(states[states.length - 1]).toBe("ready");
    player.stop();
  });

  it("keeps playing a stream that does not mark its keyframes", () => {
    const element = video();
    element.pause = vi.fn();
    const { player, socket, buffer } = mse(element, () => ({ start: 0, end: 2 }));
    player.rest(true);
    vi.mocked(element.pause).mockClear();
    stream(socket, 1);
    buffer.dispatchEvent(new Event("updateend"));
    expect(buffer.appended).toHaveLength(2);
    player.rest(false);
    player.rest(true);
    expect(element.pause).not.toHaveBeenCalled();
    player.stop();
  });

  it("drops video it cannot hold while resting, and waits for the next keyframe", () => {
    const { player, socket, buffer, element, update, setRange: setLast } = playing();
    const before = buffer.appended.length;
    player.rest(true);
    const large = (start: number, key: boolean) => {
      const frame = new Uint8Array(MAX_PENDING_BYTES / 2);
      frame.set(new Uint8Array(fragment(start * 90000, 1, key)));
      return frame.buffer;
    };
    socket.message(large(4, true));
    socket.message(large(5, false));
    socket.message(large(6, false));
    player.rest(false);
    expect(buffer.appended).toHaveLength(before);
    expect(FakeSocket.all).toHaveLength(1);
    socket.message(fragment(7 * 90000, 1, true));
    expect(buffer.appended).toHaveLength(before + 1);
    setLast({ start: 7, end: 7.04 });
    update();
    expect(element.currentTime).toBe(7);
    expect(element.paused).toBe(true);
    setLast({ start: 7, end: 7 + targetLag(8, 1 / FPS) });
    update();
    expect(element.currentTime).toBe(7);
    expect(element.paused).toBe(false);
    player.stop();
  });

  it("forgets its oldest pictures first when a resting stream grows too large", () => {
    const { player, socket, buffer } = playing();
    const before = buffer.appended.length;
    player.rest(true);
    const size = MAX_PENDING_BYTES / 4;
    for (const [start, key] of [[4, true], [4.5, false], [5, true], [5.5, false], [6, true]] as const) {
      const frame = new Uint8Array(size);
      frame.set(new Uint8Array(fragment(start * 90000, 1, key)));
      socket.message(frame.buffer);
    }
    player.rest(false);
    expect(buffer.appended[before].byteLength).toBe(3 * size);
    player.stop();
  });

  it("appends the rest of a burst without waiting for another message", () => {
    const { player, socket, buffer, update } = playing();
    vi.advanceTimersByTime(HOLD_MS);
    const before = buffer.appended.length;
    gop(socket, 2, 1);
    update();
    expect(buffer.appended).toHaveLength(before + 1);
    vi.advanceTimersByTime(HOLD_LIMIT_MS);
    expect(buffer.appended).toHaveLength(before + 2);
    expect(buffer.appended.slice(before).reduce((sum, chunk) => sum + chunk.byteLength, 0)).toBe(bytes(1));
    player.stop();
  });

  it("shifts its frames onto the wall's beat without pausing", () => {
    const { player, socket, buffer, element, update } = playing();
    const offset = performance.now() / 1000 - element.currentTime;
    const pauses = vi.mocked(element.pause).mock.calls.length;
    update();
    vi.advanceTimersByTime(HOLD_LIMIT_MS);
    const before = buffer.appended.length;
    gop(socket, 2, 1);
    vi.advanceTimersByTime(HOLD_LIMIT_MS);
    update();
    vi.advanceTimersByTime(HOLD_LIMIT_MS);
    const last = buffer.appended.slice(before).at(-1)!;
    const { start } = parseFragment(last.slice(-fragment(0, 1, false).byteLength), 90000)!;
    const beats = (start + offset) * FPS;
    expect(Math.abs(beats - Math.round(beats))).toBeLessThan(0.01);
    expect(Math.abs(start - (3 - 1 / FPS))).toBeLessThan(1 / FPS);
    expect(vi.mocked(element.pause).mock.calls.length).toBe(pauses);
    player.stop();
  });

  it("trims only up to a keyframe that is no longer needed", () => {
    const { player, socket, buffer, element, setRange, update } = playing();
    gop(socket, 2, 8);
    gop(socket, 10, 2);
    setRange({ start: 0, end: 12 });
    element.currentTime = 9.5;
    update();
    expect(buffer.removed).toEqual([[0, 2 - 0.001]]);
    setRange({ start: 2, end: 16 });
    element.currentTime = 14.5;
    update();
    expect(buffer.removed[1]).toEqual([2, 10 - 0.001]);
    player.stop();
  });

  it("reconnects every stream of a server as soon as one of them is answered", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const wall = [make(), make(), make()];
    wall.forEach((player) => player.start());
    const refuse = () => FakeSocket.all.filter((socket) => !socket.closed).forEach((socket) => socket.onclose?.());
    for (let second = 0; second < 40; second++) {
      refuse();
      vi.advanceTimersByTime(1000);
    }
    refuse();
    const sockets = FakeSocket.all.length;
    vi.advanceTimersByTime(SCOUT_MS);
    expect(FakeSocket.all.length).toBeGreaterThan(sockets);
    const scouts = FakeSocket.all.filter((socket) => !socket.closed);
    expect(scouts.length).toBeLessThan(3);
    scouts[0].message(JSON.stringify({ type: "mse", value: "video/mp4" }));
    vi.advanceTimersByTime(SPREAD_MS);
    expect(FakeSocket.all.filter((socket) => !socket.closed)).toHaveLength(3);
    wall.forEach((player) => player.stop());
    const stopped = FakeSocket.all.length;
    vi.advanceTimersByTime(RETRY_MAX_MS);
    expect(FakeSocket.all).toHaveLength(stopped);
  });

  it("tries a stream it could not decode again once that is forgotten", () => {
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const element = video();
    const player = make(element);
    player.start();
    Object.defineProperty(element, "error", { configurable: true, value: { code: 3 } });
    element.dispatchEvent(new Event("error"));
    vi.advanceTimersByTime(retryDelay(0));
    element.dispatchEvent(new Event("error"));
    expect(states[states.length - 1]).toBe("failed");
    const sockets = FakeSocket.all.length;
    vi.advanceTimersByTime(FAILURE_MEMORY_MS);
    expect(states[states.length - 1]).toBe("connecting");
    expect(FakeSocket.all).toHaveLength(sockets + 1);
    player.stop();
  });

  it("starts a swapped-in stream as far behind as the picture it replaces, within its safe range", () => {
    const starts: number[] = [];
    for (const replacing of [SUB_TARGET + 0.5, SUB_TARGET - 1, SUB_TARGET + 5]) {
      const element = video();
      vi.stubGlobal("MediaSource", FakeMediaSource);
      Object.defineProperty(element, "buffered", { get: () => ({ length: 1, start: () => 0, end: () => 10 }) });
      const player = new Go2rtcPlayer({ base: "https://frigate.test", stream: "garage_sub", video: element, replacing: () => replacing });
      players.push(player);
      player.start();
      const socket = FakeSocket.all[FakeSocket.all.length - 1];
      (FakeMediaSource.last as FakeMediaSource).open();
      socket.message(JSON.stringify({ type: "mse", value: "video/mp4" }));
      stream(socket, 6);
      (FakeMediaSource.last as FakeMediaSource).buffers[0].buffer.dispatchEvent(new Event("updateend"));
      starts.push(10 - element.currentTime);
      player.stop();
    }
    expect(starts[0]).toBeCloseTo(SUB_TARGET + 0.5);
    expect(starts[1]).toBeCloseTo(SUB_TARGET - UNDERRUN_S + 0.1);
    expect(starts[2]).toBeCloseTo(SUB_TARGET + OVERRUN_S - 0.1);
  });

  it("gives way to MSE when WebRTC connects but never shows a frame", () => {
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    vi.stubGlobal("MediaSource", FakeMediaSource);
    const player = make();
    player.start();
    FakePeer.all[0].state("connected");
    vi.advanceTimersByTime(STALL_MS);
    expect(FakeSocket.all[1].url).toContain("/live/mse/");
    player.stop();
  });

  it("retries when neither WebRTC nor MSE exists", () => {
    const player = make();
    player.start();
    expect(states).toEqual(["connecting", "retrying"]);
    expect(FakeSocket.all).toHaveLength(0);
    player.stop();
  });
});
