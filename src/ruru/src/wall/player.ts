import { streamSocketUrl } from "../app/frigate";
import { inboundVideoFrames, videoFrames, type FrameCounts } from "./diagnostics";
import { BeatKeeper, SAME_FRAME_S, beat } from "./beat";
import { MAX_DPB_FRAMES, join, moveFragment, parseFragment, parseInit } from "./fmp4";
import { ExpiringSet } from "./memory";
import { openPlaybackCounter } from "./playbackLog";
import { serverAnswered, waitForServer } from "./recovery";
import { sampleTogether } from "./sampling";

export type PlayerState = "connecting" | "ready" | "playing" | "stalled" | "retrying" | "failed";

export interface PlayerOptions {
  base: string;
  stream: string;
  video: HTMLVideoElement;
  onState?: (state: PlayerState) => void;
  replacing?: () => number | undefined;
}

export const WEBRTC_TIMEOUT_MS = 5000;
export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 30000;
export const KEEP_S = 5;
export const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_FRAGMENTS = 512;
const MAX_RESTING_FRAGMENTS = 1024;
export const MIN_LAG_S = 1;
export const RESERVE_S = 0.6;
export const UNDERRUN_S = 0.4;
export const UNDERRUN_MS = 1000;
export const OVERRUN_S = 0.8;
export const OVERRUN_MS = 1000;
export const HOLD_MS = 100;
export const HOLD_LIMIT_MS = 150;
export const SAMPLE_WAIT_MS = 1000;
export const LATE_SAMPLES = 2;
export const CATCH_UP_EVERY_MS = 60 * 1000;
const LATE_SHARE = 0.5;
const OFFSET_ERROR_S = 0.01;
const RETRY_SPREAD = 0.25;
const BEFORE_KEY_S = 0.001;
const MIN_TRIM_S = 1.9;
const SWAP_MARGIN_S = 0.1;
const INTERVALS_KEPT = 31;

export const STALL_MS = 10000;
export const STALE_MS = 4000;
export const STALL_CHECK_MS = 2000;
export const DECODE_FAILURES = 2;
export const FAILURE_MEMORY_MS = 10 * 60 * 1000;

const MEDIA_ERR_DECODE = 3;

const webrtcFailures = new ExpiringSet(FAILURE_MEMORY_MS);
const undecodable = new ExpiringSet(FAILURE_MEMORY_MS);
const streamKey = (base: string, stream: string) => `${base}\n${stream}`;

export function isUndecodable(base: string, stream: string): boolean {
  return undecodable.has(streamKey(base, stream));
}

export function forgetFailures(): void {
  webrtcFailures.clear();
  undecodable.clear();
}

export function targetLag(holdFrames: number, interval: number | undefined): number {
  return interval === undefined ? MIN_LAG_S : Math.max(MIN_LAG_S, holdFrames * interval + RESERVE_S);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const MSE_CODECS = ["avc1.640029", "avc1.64002A", "avc1.640033", "hvc1.1.6.L153.B0"];

export function retryDelay(attempt: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
}

export function supportedMseCodecs(isTypeSupported: (type: string) => boolean): string {
  return MSE_CODECS.filter((codec) => isTypeSupported(`video/mp4; codecs="${codec}"`)).join();
}

export function playsAnyVideo(): boolean {
  return typeof MediaSource === "undefined" || supportedMseCodecs((type) => MediaSource.isTypeSupported(type)) !== "";
}

const isCodecRefusal = (message: string) => /codecs not matched:.*\b(H26[45]|VP[89]|AV1|JPEG|RAW)\b.*=>/.test(message);

type Mode = "webrtc" | "mse";

interface Queued {
  chunk: ArrayBuffer;
  start?: number;
  key?: boolean;
}

interface MsePlayback {
  lag(): number | undefined;
  target(): number;
  frames(): Promise<FrameCounts | undefined>;
  rest(on: boolean): void;
  arrived(): number | undefined;
}

export class Go2rtcPlayer {
  private readonly options: PlayerOptions;
  private socket: WebSocket | null = null;
  private peer: RTCPeerConnection | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private onPlaying: (() => void) | null = null;
  private firstFrame: number | null = null;
  private disposeMse: (() => void) | null = null;
  private mse: MsePlayback | null = null;
  private onError: (() => void) | null = null;
  private attempt = 0;
  private stopped = true;
  private state: PlayerState | null = null;
  private mode: Mode | null = null;
  private webrtcFailed = false;
  private decodeErrors = 0;
  private movedAt: number | undefined;
  private generation = 0;
  private resting = false;
  private answered = false;
  private stopWaiting: (() => void) | null = null;
  private restartClock: (() => void) | null = null;

  constructor(options: PlayerOptions) {
    this.options = options;
  }

  connection() {
    return {
      generation: this.generation,
      transport: this.peer ? "WebRTC" : this.socket ? "MSE" : undefined,
      status: this.peer?.connectionState ?? (this.socket ? (this.socket.readyState === WebSocket.OPEN ? "connected" : "connecting") : undefined),
      fallback: this.mode === "mse" && typeof RTCPeerConnection !== "undefined",
      target: this.mse?.target(),
    };
  }

  async frames(): Promise<FrameCounts | undefined> {
    const { peer } = this;
    if (peer && typeof peer.getStats === "function") {
      const counts = await peer.getStats().then(inboundVideoFrames, () => undefined);
      if (counts) return counts;
    }
    return (await this.mse?.frames()) ?? videoFrames(this.options.video);
  }

  lag(): number | undefined {
    return this.mse?.lag();
  }

  lastFrameAt(): number | undefined {
    return this.movedAt;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.decodeErrors = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.teardown();
  }

  rest(on: boolean): void {
    if (on === this.resting) return;
    this.resting = on;
    if (on && this.firstFrame !== null) {
      this.options.video.cancelVideoFrameCallback(this.firstFrame);
      this.firstFrame = null;
    }
    this.mse?.rest(on);
  }

  private connect(): void {
    this.teardown();
    this.answered = false;
    this.setState("connecting");
    const mode: Mode = this.webrtcAvailable() ? "webrtc" : "mse";
    this.mode = mode;
    const generation = ++this.generation;
    this.watch(generation, mode);
    if (mode === "webrtc") this.startWebRtc(generation);
    else this.startMse(generation);
  }

  private watch(generation: number, mode: Mode): void {
    const { video } = this.options;
    let shown = false;
    const show = () => {
      if (shown || !this.current(generation)) return;
      shown = true;
      this.decodeErrors = 0;
      this.movedAt = Date.now();
      this.playing();
    };
    this.onPlaying = () => {
      if (shown || !this.current(generation)) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        if (this.firstFrame === null) this.firstFrame = video.requestVideoFrameCallback(show);
      }
      else if (mode === "webrtc" ? video.readyState >= HAVE_CURRENT_DATA : decoded(video)) show();
    };
    video.addEventListener("playing", this.onPlaying);
    this.onError = () => this.retry(generation);
    video.addEventListener("error", this.onError);

    let last = mode === "webrtc" ? video.currentTime : progress(video);
    let lastMoved = Date.now();
    let checking = false;
    let arrived: number | undefined;
    this.restartClock = () => {
      lastMoved = Date.now();
    };
    const check = (now: number) => {
      if (!this.current(generation)) return;
      const wasArrived = arrived;
      arrived = this.mse?.arrived();
      if (arrived !== undefined || wasArrived !== undefined) {
        if (arrived !== wasArrived) {
          lastMoved = Date.now();
          if (this.state === "stalled") this.setState(shown ? "playing" : "ready");
        } else this.checkStill(generation, lastMoved);
      } else if (moved(video, last, now)) {
        lastMoved = Date.now();
        if (!video.paused && (mode === "webrtc" ? now > 0 : decoded(video))) show();
        if (shown) this.movedAt = lastMoved;
        if (this.state === "stalled") this.setState("playing");
      } else if (mode === "webrtc" && !shown && Date.now() - lastMoved >= STALL_MS) this.fallBack(generation, false);
      else this.checkStill(generation, lastMoved);
      last = now;
    };
    this.watchdog = setInterval(() => {
      if (checking) return;
      const peer = mode === "webrtc" ? this.peer : null;
      if (peer && typeof peer.getStats === "function") {
        checking = true;
        void peer
          .getStats()
          .then(inboundVideoFrames, () => undefined)
          .then((counts) => {
            checking = false;
            check(counts ? counts.shown : video.currentTime);
          });
      } else check(mode === "webrtc" ? video.currentTime : progress(video));
    }, STALL_CHECK_MS);
  }

  private checkStill(generation: number, since: number): void {
    const still = Date.now() - since;
    if (still >= STALL_MS) this.retry(generation, !this.answered);
    else if (still >= STALE_MS && (this.state === "playing" || this.state === "ready")) this.setState("stalled");
  }

  private heard(): void {
    if (this.answered) return;
    this.answered = true;
    this.restartClock?.();
    serverAnswered(this.options.base);
  }

  private webrtcAvailable(): boolean {
    return !this.webrtcFailed && !webrtcFailures.has(this.options.base) && typeof RTCPeerConnection !== "undefined";
  }

  private current(generation: number): boolean {
    return !this.stopped && generation === this.generation;
  }

  private setState(state: PlayerState): void {
    this.state = state;
    this.options.onState?.(state);
  }

  private playing(): void {
    this.attempt = 0;
    this.setState("playing");
  }

  private retry(generation: number, serverLost = false): void {
    if (!this.current(generation)) return;
    if (this.options.video.error?.code === MEDIA_ERR_DECODE && ++this.decodeErrors >= DECODE_FAILURES) {
      this.fail();
      return;
    }
    this.setState("retrying");
    this.teardown();
    const delay = retryDelay(this.attempt++) * (1 - Math.random() * RETRY_SPREAD);
    if (serverLost) {
      this.stopWaiting = waitForServer(this.options.base, delay, (answered) => {
        this.stopWaiting = null;
        if (answered) this.attempt = 0;
        this.connect();
      });
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private fail(): void {
    const { base, stream } = this.options;
    undecodable.add(streamKey(base, stream));
    this.giveUp();
  }

  private giveUp(): void {
    this.stopped = true;
    this.setState("failed");
    this.teardown();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start();
    }, FAILURE_MEMORY_MS);
  }

  private fallBack(generation: number, serverWide = true): void {
    if (!this.current(generation)) return;
    if (serverWide) webrtcFailures.add(this.options.base);
    else this.webrtcFailed = true;
    this.connect();
  }

  private startWebRtc(generation: number): void {
    const { base, stream, video } = this.options;
    const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle" });
    this.peer = peer;
    peer.addTransceiver("video", { direction: "recvonly" });
    let connected = false;

    const socket = new WebSocket(streamSocketUrl(base, "webrtc", stream));
    this.socket = socket;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!connected) this.fallBack(generation);
    }, WEBRTC_TIMEOUT_MS);

    const send = (type: string, value: string) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, value }));
    };

    const media = new MediaStream();
    peer.ontrack = (event) => {
      if (!this.current(generation)) return;
      media.addTrack(event.track);
      if (video.srcObject !== media) video.srcObject = media;
      play(video);
    };
    peer.onicecandidate = (event) => {
      send("webrtc/candidate", event.candidate ? event.candidate.candidate : "");
    };
    peer.onconnectionstatechange = () => {
      if (!this.current(generation)) return;
      const state = peer.connectionState;
      if (state === "connected") {
        connected = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
      } else if (state === "failed" || state === "disconnected" || state === "closed") {
        if (connected) this.retry(generation);
        else this.fallBack(generation);
      }
    };

    socket.onopen = async () => {
      try {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        send("webrtc/offer", offer.sdp ?? "");
      } catch {
        this.fallBack(generation);
      }
    };
    socket.onmessage = (event: MessageEvent) => {
      if (!this.current(generation) || typeof event.data !== "string") return;
      this.heard();
      const message = parseMessage(event.data);
      if (!message) return;
      if (message.type === "webrtc/answer") {
        void peer.setRemoteDescription({ type: "answer", sdp: message.value }).catch(() => this.fallBack(generation));
      } else if (message.type === "webrtc/candidate") {
        if (message.value) void peer.addIceCandidate({ candidate: message.value, sdpMid: "0" }).catch(() => {});
      } else if (message.type === "error") {
        if (connected) this.retry(generation);
        else this.fallBack(generation, false);
      }
    };
    socket.onclose = () => {
      if (!connected) this.fallBack(generation);
    };
  }

  private startMse(generation: number): void {
    const { base, stream, video } = this.options;
    if (typeof MediaSource === "undefined") {
      this.retry(generation);
      return;
    }
    if (!playsAnyVideo()) {
      this.giveUp();
      return;
    }
    const source = new MediaSource();
    video.srcObject = null;
    video.autoplay = false;
    video.src = URL.createObjectURL(source);
    const socket = new WebSocket(streamSocketUrl(base, "mse", stream));
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    const counters = openPlaybackCounter(streamKey(base, stream));
    let buffer: SourceBuffer | null = null;
    let init: ArrayBuffer | null = null;
    let queue: Queued[] = [];
    let queuedBytes = 0;
    let appendedAt = 0;
    const isFrame = (chunk: ArrayBuffer) =>
      chunk.byteLength < 8 || new DataView(chunk).getUint32(4) !== 0x66747970;

    let timescale: number | undefined;
    let holdFrames = MAX_DPB_FRAMES;
    let lastRaw: number | undefined;
    const intervals: number[] = [];
    const interval = () => (intervals.length >= 3 ? median(intervals) : undefined);
    const target = () => targetLag(holdFrames, interval());
    const keys: number[] = [];
    let keysKnown = true;
    let arrivals = 0;

    const due: number[] = [];
    let shown = 0;
    let dropped = 0;
    let measured = false;
    let counting = false;
    let lastPresented = 0;
    let lateSamples = 0;
    let caughtUpAt = -Infinity;
    const countFrame = (chunk: ArrayBuffer): Queued => {
      counters.arrived();
      if (arrivals++ === 0) this.restartClock?.();
      const parsed = timescale === undefined ? undefined : parseFragment(chunk, timescale);
      if (!parsed) return { chunk };
      const { key } = parsed;
      const fresh = lastRaw === undefined || parsed.start - lastRaw >= SAME_FRAME_S;
      if (fresh && lastRaw !== undefined) {
        intervals.push(parsed.start - lastRaw);
        if (intervals.length > INTERVALS_KEPT) intervals.shift();
      }
      lastRaw = parsed.start;
      const start = moveFragment(chunk, parsed, keeper.place(parsed.start, beat(intervals), offset));
      if (fresh) {
        due.push(start);
        if (due.length > MAX_PENDING_FRAGMENTS) due.shift();
      }
      if (key) keys.push(start);
      return { chunk, start, key };
    };

    const counts = typeof video.requestVideoFrameCallback === "function";
    let frameCallback: number | undefined;
    const sampled: (() => void)[] = [];
    let sampleTimer: ReturnType<typeof setTimeout> | undefined;
    const endSample = () => {
      if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
      frameCallback = undefined;
      clearTimeout(sampleTimer);
      for (const done of sampled.splice(0)) done();
    };
    const sample = () => {
      if (!counts || !started || resting() || frameCallback !== undefined) return;
      frameCallback = video.requestVideoFrameCallback(presented);
      sampleTimer = setTimeout(endSample, SAMPLE_WAIT_MS);
    };
    const presented = (_now?: number, frame?: VideoFrameCallbackMetadata) => {
      if (!this.current(generation)) return;
      let delta = 1;
      if (frame && typeof frame.presentedFrames === "number") {
        delta = frame.presentedFrames >= lastPresented
          ? frame.presentedFrames - lastPresented
          : Math.max(1, frame.presentedFrames);
        lastPresented = frame.presentedFrames;
      }
      shown += delta;
      counters.presented(delta);
      const mediaTime = frame?.mediaTime;
      if (typeof mediaTime === "number" && Number.isFinite(mediaTime)) {
        let turns = 0;
        while (due.length > 0 && due[0] <= mediaTime + SAME_FRAME_S) {
          due.shift();
          turns++;
        }
        const missed = counting ? Math.max(0, turns - delta) : 0;
        if (missed > 0) {
          dropped += missed;
          counters.dropped(missed);
        }
        lateSamples = missed > turns * LATE_SHARE ? lateSamples + 1 : 0;
        counting = measured = true;
        if (lateSamples >= LATE_SAMPLES) catchUp();
      }
      frameCallback = undefined;
      endSample();
    };
    const stopSampling = sampleTogether(sample);

    const lag = () => {
      const ranges = video.buffered;
      return ranges && ranges.length > 0 ? ranges.end(ranges.length - 1) - video.currentTime : undefined;
    };
    this.mse = {
      lag,
      target,
      frames: async () => {
        sample();
        if (frameCallback !== undefined) await new Promise<void>((done) => sampled.push(done));
        return counts && measured ? { shown, dropped } : videoFrames(video);
      },
      rest: (on) => {
        if (!keysKnown) return;
        if (on) video.pause();
        else wake();
      },
      arrived: () => (resting() ? arrivals : undefined),
    };

    const listeners = new AbortController();
    this.disposeMse = () => {
      listeners.abort();
      counters.close();
      queue = [];
      clearTimeout(holdTimer);
      stopSampling();
      endSample();
      this.mse = null;
    };
    let waiting = true;
    let started = false;
    let replacing: number | undefined;
    let underSince: number | undefined;
    let overSince: number | undefined;
    let waking = false;
    let unsent = false;
    let needsKey = false;
    const resting = () => this.resting && keysKnown;
    const keeper = new BeatKeeper();
    let offset: number | undefined;
    const findOffset = (position: number) => {
      const now = performance.now() / 1000 - position;
      offset = offset === undefined || Math.abs(now - offset) > OFFSET_ERROR_S ? now : Math.min(now, offset);
    };
    const wake = () => {
      waking = started;
      offset = undefined;
      unsent = queue.length > 0 || needsKey;
      counting = false;
      lateSamples = 0;
      underSince = overSince = undefined;
      flush();
    };
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    const flush = (now = performance.now()) => {
      if (!buffer || buffer.updating) return;
      try {
        if (init) {
          buffer.appendBuffer(init);
          init = null;
        } else if (queue.length > 0 && !resting()) {
          const held = now - appendedAt;
          if (!waiting && !waking && held < HOLD_MS) {
            holdTimer ??= setTimeout(() => {
              holdTimer = undefined;
              flush();
            }, HOLD_LIMIT_MS - held);
            return;
          }
          clearTimeout(holdTimer);
          holdTimer = undefined;
          const chunks = queue.map(({ chunk }) => chunk);
          queue = [];
          queuedBytes = 0;
          appendedAt = now;
          unsent = false;
          buffer.appendBuffer(join(chunks));
        } else if (waking) keepUp();
      } catch {
        this.retry(generation);
      }
    };
    const forgetAll = () => {
      queue = [];
      queuedBytes = 0;
      needsKey = true;
    };
    const dropBefore = (index: number) => {
      for (const { chunk } of queue.splice(0, index)) queuedBytes -= chunk.byteLength;
    };
    const tooMuch = () => queuedBytes > MAX_PENDING_BYTES || queue.length > MAX_RESTING_FRAGMENTS;
    const forgetOld = () => {
      const newest = queue[queue.length - 1];
      if (!newest.key && !tooMuch()) return;
      const needed = (newest.start ?? 0) - target() - OVERRUN_S;
      dropBefore(Math.max(0, queue.findLastIndex(({ key, start }) => key && start !== undefined && start <= needed)));
      while (tooMuch()) {
        const next = queue.findIndex(({ key }, index) => key && index > 0);
        if (next < 0) return forgetAll();
        dropBefore(next);
      }
      const kept = queue[0].start ?? 0;
      while (due.length > 0 && due[0] < kept) due.shift();
      while (keys.length > 1 && keys[0] < kept) keys.shift();
    };
    const keepFrom = (oldest: number, position: number) => {
      if (keys.length === 0) return oldest;
      const limit = Math.min(oldest, position);
      while (keys.length > 1 && keys[1] <= limit) keys.shift();
      return keys[0] <= limit ? keys[0] - BEFORE_KEY_S : -Infinity;
    };
    const startAt = (goal: number) =>
      replacing === undefined
        ? goal
        : Math.min(Math.max(replacing, goal - UNDERRUN_S + SWAP_MARGIN_S), goal + OVERRUN_S - SWAP_MARGIN_S);
    const jump = (end: number, goal: number) => {
      const at = Math.max(end - goal, video.buffered.start(video.buffered.length - 1));
      video.currentTime = at;
      if (end - at >= goal - UNDERRUN_S) return true;
      waiting = true;
      video.pause();
      return false;
    };
    const skip = (end: number, goal: number) => {
      underSince = overSince = undefined;
      counters.skipped();
      counting = false;
      lateSamples = 0;
      jump(end, goal);
    };
    const catchUp = () => {
      const now = performance.now();
      if (now - caughtUpAt < CATCH_UP_EVERY_MS || waiting || waking || resting() || video.seeking || video.buffered.length === 0) return;
      caughtUpAt = now;
      skip(video.buffered.end(video.buffered.length - 1), target());
    };
    const keepUp = () => {
      if (!buffer || buffer.updating || resting() || (waking && unsent) || !video.buffered || video.buffered.length === 0) return;
      const end = video.buffered.end(video.buffered.length - 1);
      const goal = target();
      const keep = Math.max(KEEP_S, goal + OVERRUN_S + 1);
      const first = video.buffered.start(0);
      const cut = keepFrom(end - keep, video.currentTime);
      if (cut - first >= MIN_TRIM_S) {
        try {
          buffer.remove(first, cut);
        } catch {
        }
      }
      const position = video.currentTime;
      const behind = end - position;
      counters.lag(behind, goal, interval());
      if (waiting) {
        if (!started) {
          replacing ??= this.options.replacing?.();
          if (timescale !== undefined && interval() === undefined) return;
        }
        const at = startAt(goal);
        if (behind < at) return;
        waiting = false;
        underSince = overSince = undefined;
        const fresh = !started;
        started = true;
        replacing = undefined;
        if (fresh && (behind > at + SWAP_MARGIN_S || video.currentTime < first)) {
          video.currentTime = end - at;
          play(video);
          return;
        }
      }
      if (waking) {
        waking = false;
        if (behind > goal + OVERRUN_S && !jump(end, goal)) return;
        play(video);
        return;
      }
      if (video.paused || video.seeking) offset = undefined;
      else findOffset(position);
      if (video.paused) play(video);
      if (video.seeking) return;
      const now = performance.now();
      overSince = behind > goal + OVERRUN_S ? (overSince ?? now) : undefined;
      underSince = behind < goal - UNDERRUN_S ? (underSince ?? now) : undefined;
      if (behind > keep || (overSince !== undefined && now - overSince >= OVERRUN_MS)) {
        skip(end, goal);
      } else if (underSince !== undefined && now - underSince >= UNDERRUN_MS) {
        underSince = undefined;
        waiting = true;
        counters.paused();
        video.pause();
      }
    };

    socket.onopen = () => {
      counters.connected();
      socket.send(JSON.stringify({ type: "mse", value: supportedMseCodecs((type) => MediaSource.isTypeSupported(type)) }));
    };
    socket.onmessage = (event: MessageEvent) => {
      if (!this.current(generation)) return;
      this.heard();
      if (typeof event.data === "string") {
        const message = parseMessage(event.data);
        if (message?.type === "mse" && !buffer) {
          const create = () => {
            if (!this.current(generation)) return;
            try {
              buffer = source.addSourceBuffer(message.value);
              buffer.mode = "segments";
              try {
                source.duration = Infinity;
              } catch {
              }
              buffer.addEventListener("updateend", () => {
                if (!this.current(generation)) return;
                keepUp();
                flush();
              }, { signal: listeners.signal });
              flush();
            } catch (error) {
              if (error instanceof DOMException && error.name === "NotSupportedError") this.fail();
              else this.retry(generation);
            }
          };
          if (source.readyState === "open") create();
          else source.addEventListener("sourceopen", create, { once: true, signal: listeners.signal });
        } else if (message?.type === "error") {
          if (isCodecRefusal(message.value)) this.fail();
          else this.retry(generation);
        }
        return;
      }
      const chunk = event.data as ArrayBuffer;
      if (!resting() && (queuedBytes + chunk.byteLength > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_FRAGMENTS)) {
        this.retry(generation);
        return;
      }
      if (!isFrame(chunk)) {
        const track = parseInit(chunk);
        if (track) {
          timescale = track.timescale;
          holdFrames = track.holdFrames ?? MAX_DPB_FRAMES;
        }
        init = chunk;
        flush();
        return;
      }
      const frame = countFrame(chunk);
      if (needsKey && !frame.key) return;
      needsKey = false;
      queuedBytes += chunk.byteLength;
      queue.push(frame);
      if (frame.key === undefined && keysKnown) {
        const rested = resting();
        keysKnown = false;
        if (rested) wake();
      }
      if (resting()) {
        forgetOld();
        if (this.state === "connecting") {
          this.attempt = 0;
          this.setState("ready");
        }
      } else flush();
    };
    socket.onclose = () => this.retry(generation, !this.answered);
  }

  private teardown(): void {
    this.generation++;
    this.stopWaiting?.();
    this.stopWaiting = null;
    this.restartClock = null;
    this.disposeMse?.();
    this.disposeMse = null;
    if (this.firstFrame !== null) this.options.video.cancelVideoFrameCallback(this.firstFrame);
    this.firstFrame = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.onPlaying) this.options.video.removeEventListener("playing", this.onPlaying);
    this.onPlaying = null;
    if (this.onError) this.options.video.removeEventListener("error", this.onError);
    this.onError = null;
    const { socket, peer } = this;
    this.socket = null;
    this.peer = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close();
    }
    peer?.close();
    const { video } = this.options;
    if (video.src) {
      URL.revokeObjectURL(video.src);
      video.removeAttribute("src");
    }
    video.srcObject = null;
  }
}

const HAVE_CURRENT_DATA = 2;

function progress(video: HTMLVideoElement): number {
  return videoFrames(video)?.shown ?? video.currentTime;
}

function decoded(video: HTMLVideoElement): boolean {
  const frames = videoFrames(video);
  return frames ? frames.shown > 0 : video.readyState >= HAVE_CURRENT_DATA;
}

function moved(video: HTMLVideoElement, last: number, now: number): boolean {
  if (video.readyState < HAVE_CURRENT_DATA) return false;
  return now > last || (now < last && now > 0);
}

function play(video: HTMLVideoElement): void {
  try {
    void video.play()?.catch(() => {});
  } catch {
  }
}

interface Message {
  type: string;
  value: string;
}

function parseMessage(data: string): Message | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (parsed && typeof parsed === "object" && "type" in parsed && typeof parsed.type === "string") {
      const value = "value" in parsed && typeof parsed.value === "string" ? parsed.value : "";
      return { type: parsed.type, value };
    }
  } catch {
  }
  return null;
}
