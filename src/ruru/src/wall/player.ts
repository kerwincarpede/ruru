import { streamSocketUrl } from "../app/frigate";
import { inboundVideoFrames, videoFrames, type FrameCounts } from "./diagnostics";
import { MAX_DPB_FRAMES, fragmentStart, parseInit } from "./fmp4";
import { ExpiringSet } from "./memory";
import { openPlaybackCounter } from "./playbackLog";

/**
 * A live player for one go2rtc stream, modelled on go2rtc's MIT-licensed
 * video-rtc.js. It tries WebRTC first for the lowest delay, falls back to
 * MSE (fMP4 over a WebSocket) when WebRTC is missing or fails to connect,
 * and reconnects with a growing delay when the stream drops.
 */

/**
 * What a player is doing, for the tile to show. `stalled` means the picture
 * stopped moving but the connection is still up; `failed` means the webview
 * cannot decode the stream, so the player gave up on it.
 */
export type PlayerState = "connecting" | "playing" | "stalled" | "retrying" | "failed";

export interface PlayerOptions {
  /** The Frigate URL, such as `http://frigate.local:5000`. */
  base: string;
  /** The go2rtc stream name. */
  stream: string;
  video: HTMLVideoElement;
  onState?: (state: PlayerState) => void;
  /**
   * How far behind the newest frame the picture this player replaces is, if
   * it is replacing one. MSE starts as far behind, within its safe range, so
   * the picture does not step back in time when the tile swaps streams.
   */
  replacing?: () => number | undefined;
}

/** How long WebRTC may take to connect before MSE is tried instead. */
export const WEBRTC_TIMEOUT_MS = 5000;
/** The first reconnect delay; each failure doubles it up to the maximum. */
export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 30000;
/** MSE keeps at least this many seconds of video behind the newest frame. */
export const KEEP_S = 5;
/** Per-player backlog before the SourceBuffer: 8 MiB allows two seconds at 32 Mbit/s. */
export const MAX_PENDING_BYTES = 8 * 1024 * 1024;
/** Bound queue bookkeeping too, even when the server delivers tiny fragments. */
const MAX_PENDING_FRAGMENTS = 512;
/** MSE plays at least this far behind the newest frame. */
export const MIN_LAG_S = 1;
/** MSE also plays this much further behind than its decoder holds frames back, for frames that arrive unevenly. */
export const RESERVE_S = 0.6;
/** Playback that stays this much closer than its target for UNDERRUN_MS waits until it is back at the target. */
export const UNDERRUN_S = 0.4;
export const UNDERRUN_MS = 1000;
/** Playback that stays this much further behind than its target for OVERRUN_MS skips forward to the target. */
export const OVERRUN_S = 0.8;
export const OVERRUN_MS = 1000;
/** A swapped-in stream starts at least this far inside its safe range. */
const SWAP_MARGIN_S = 0.1;
/** Fragment gaps kept for the frame interval: the median ignores the odd short or long one. */
const INTERVALS_KEPT = 31;
/** Fragments less than this apart count as one frame shown. */
const SAME_FRAME_S = 0.005;

/** A stream whose picture has not moved for this long is reconnected. */
export const STALL_MS = 10000;
/** A playing stream whose picture has not moved for this long shows as stalled. */
export const STALE_MS = 4000;
/** How often the picture is checked for movement. */
export const STALL_CHECK_MS = 2000;
/** This many decode errors in a row, with no frame shown between them, mean the stream cannot play here. */
export const DECODE_FAILURES = 2;
/**
 * How long a failure is remembered: a server whose WebRTC did not connect
 * goes straight to MSE, and a stream that could not be decoded is skipped.
 * Afterwards both are tried again, in case the server was fixed.
 */
export const FAILURE_MEMORY_MS = 10 * 60 * 1000;

/** MediaError.MEDIA_ERR_DECODE. */
const MEDIA_ERR_DECODE = 3;

/** Frigate servers, by base URL, whose WebRTC recently failed to connect. */
const webrtcFailures = new ExpiringSet(FAILURE_MEMORY_MS);
/** Streams, by base URL and name, the webview recently failed to decode. */
const undecodable = new ExpiringSet(FAILURE_MEMORY_MS);
const streamKey = (base: string, stream: string) => `${base}\n${stream}`;

/** Whether `stream` recently failed to decode here, so a tile should play another one. */
export function isUndecodable(base: string, stream: string): boolean {
  return undecodable.has(streamKey(base, stream));
}

/** Forgets every remembered failure. For tests. */
export function forgetFailures(): void {
  webrtcFailures.clear();
  undecodable.clear();
}

/**
 * How far behind the newest frame MSE plays a stream: far enough that its
 * decoder has every frame ready before its turn, with RESERVE_S to spare, and
 * at least MIN_LAG_S. `holdFrames` is how many frames the decoder holds back,
 * `interval` the time between frames; an unknown interval gives MIN_LAG_S.
 */
export function targetLag(holdFrames: number, interval: number | undefined): number {
  return interval === undefined ? MIN_LAG_S : Math.max(MIN_LAG_S, holdFrames * interval + RESERVE_S);
}

/** The middle of `values`, which must not be empty. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The video codecs go2rtc can send over MSE, from video-rtc.js. Tiles are
 * muted, so no audio codec is asked for: a stream that declares audio but
 * sends none would otherwise never become playable.
 */
const MSE_CODECS = ["avc1.640029", "avc1.64002A", "avc1.640033", "hvc1.1.6.L153.B0"];

/** The delay before reconnect attempt `attempt` (0 is the first). */
export function retryDelay(attempt: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
}

/** The MSE codecs this webview can play, comma-separated as go2rtc expects. */
export function supportedMseCodecs(isTypeSupported: (type: string) => boolean): string {
  return MSE_CODECS.filter((codec) => isTypeSupported(`video/mp4; codecs="${codec}"`)).join();
}

type Mode = "webrtc" | "mse";

/** What MSE playback is doing right now, for the stream info overlay and the tile. */
interface MsePlayback {
  /** How far behind the newest frame received the picture is, in seconds. */
  lag(): number | undefined;
  /** How far behind the player means to play. */
  target(): number;
  frames(): FrameCounts | undefined;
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
  /** WebRTC gave this stream no picture, so this player sticks to MSE. */
  private webrtcFailed = false;
  /** Decode errors since a frame was last shown. */
  private decodeErrors = 0;
  /** When the picture last moved, for the tile to say how old a frozen frame is. */
  private movedAt: number | undefined;
  /** Bumped on every connection, so late events from an old one are ignored. */
  private generation = 0;

  constructor(options: PlayerOptions) {
    this.options = options;
  }

  /** Local transport details; no extra connection or network request. */
  connection() {
    return {
      generation: this.generation,
      transport: this.peer ? "WebRTC" : this.socket ? "MSE" : undefined,
      status: this.peer?.connectionState ?? (this.socket ? (this.socket.readyState === WebSocket.OPEN ? "connected" : "connecting") : undefined),
      fallback: this.mode === "mse" && typeof RTCPeerConnection !== "undefined",
      /** MSE only: how far behind the newest frame the player means to play. */
      target: this.mse?.target(),
    };
  }

  /**
   * The stream's frame counters since it connected. MSE counts the frames
   * the screen showed against the frames whose turn came, because WebKitGTK's
   * own counters call a frame its hardware decoder had ready too late
   * neither shown nor dropped. WebRTC reads them from the connection's stats,
   * because WebKit counts no frames on a MediaStream video element.
   */
  async frames(): Promise<FrameCounts | undefined> {
    const { peer } = this;
    if (peer && typeof peer.getStats === "function") {
      const counts = await peer.getStats().then(inboundVideoFrames, () => undefined);
      if (counts) return counts;
    }
    return this.mse?.frames() ?? videoFrames(this.options.video);
  }

  /** MSE only: how far behind the newest frame received the picture is, in seconds. */
  lag(): number | undefined {
    return this.mse?.lag();
  }

  /** When the picture last moved (as `Date.now()`), or undefined before the first frame. */
  lastFrameAt(): number | undefined {
    return this.movedAt;
  }

  /** Starts playing. Calling it while playing does nothing. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.decodeErrors = 0;
    this.connect();
  }

  /** Stops playing and closes every connection. */
  stop(): void {
    this.stopped = true;
    this.teardown();
  }

  private connect(): void {
    this.teardown();
    this.setState("connecting");
    const mode: Mode = this.webrtcAvailable() ? "webrtc" : "mse";
    this.mode = mode;
    const generation = ++this.generation;
    this.watch(generation, mode);
    if (mode === "webrtc") this.startWebRtc(generation);
    else this.startMse(generation);
  }

  /**
   * Playing means a frame was decoded, not that bytes arrived or that the
   * element says `playing` (WebKit can say so with nothing decoded). Until
   * then, and whenever no new frame is decoded for STALL_MS, the stream
   * reconnects.
   */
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
      // WebKit counts no frames on a MediaStream, so WebRTC asks for a picture instead.
      else if (mode === "webrtc" ? video.readyState >= HAVE_CURRENT_DATA : decoded(video)) show();
    };
    video.addEventListener("playing", this.onPlaying);
    this.onError = () => this.retry(generation);
    video.addEventListener("error", this.onError);

    let last = mode === "webrtc" ? video.currentTime : progress(video);
    let lastMoved = Date.now();
    let checking = false;
    const check = (now: number) => {
      if (!this.current(generation)) return;
      if (moved(video, last, now)) {
        lastMoved = Date.now();
        // A frame can decode after the element's `playing` event.
        if (!video.paused && (mode === "webrtc" ? now > 0 : decoded(video))) show();
        if (shown) this.movedAt = lastMoved;
        if (this.state === "stalled") this.setState("playing");
      } else if (Date.now() - lastMoved >= STALL_MS) {
        // WebRTC that connects but never shows a frame gives way to MSE.
        if (mode === "webrtc" && !shown) this.fallBack(generation, false);
        else this.retry(generation);
      } else if (shown && this.state === "playing" && Date.now() - lastMoved >= STALE_MS) {
        this.setState("stalled");
      }
      last = now;
    };
    this.watchdog = setInterval(() => {
      if (checking) return;
      // WebKit counts no frames on a MediaStream, so WebRTC counts the
      // frames its connection decoded, or failing that the play position.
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

  /**
   * The connection dropped: try again after the backoff delay. A stream the
   * webview keeps failing to decode is given up on instead. The state is set
   * before the video is cleared, so the tile can keep its last frame.
   */
  private retry(generation: number): void {
    if (!this.current(generation)) return;
    if (this.options.video.error?.code === MEDIA_ERR_DECODE && ++this.decodeErrors >= DECODE_FAILURES) {
      this.fail();
      return;
    }
    this.setState("retrying");
    this.teardown();
    const delay = retryDelay(this.attempt++);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  /** The webview cannot decode this stream: stop, and remember it so tiles play another. */
  private fail(): void {
    const { base, stream } = this.options;
    undecodable.add(streamKey(base, stream));
    this.stopped = true;
    this.setState("failed");
    this.teardown();
  }

  /**
   * WebRTC did not work: use MSE straight away. When it did not connect at
   * all, every player for this server skips WebRTC for a while; when only
   * this stream failed, only this player does.
   */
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
    // Video only: tiles are muted, and a silent audio track must not hold playback up.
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

    // One stream for the connection's video and audio tracks, which arrive
    // in separate track events and may not share a stream of their own.
    const media = new MediaStream();
    peer.ontrack = (event) => {
      if (!this.current(generation)) return;
      media.addTrack(event.track);
      if (video.srcObject !== media) video.srcObject = media;
      play(video);
    };
    peer.onicecandidate = (event) => {
      // An empty candidate tells go2rtc there are no more.
      send("webrtc/candidate", event.candidate ? event.candidate.candidate : "");
    };
    peer.onconnectionstatechange = () => {
      if (!this.current(generation)) return;
      const state = peer.connectionState;
      if (state === "connected") {
        connected = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        // The tile shows as playing once the video's first frame plays.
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
      const message = parseMessage(event.data);
      if (!message) return;
      if (message.type === "webrtc/answer") {
        void peer.setRemoteDescription({ type: "answer", sdp: message.value }).catch(() => this.fallBack(generation));
      } else if (message.type === "webrtc/candidate") {
        if (message.value) void peer.addIceCandidate({ candidate: message.value, sdpMid: "0" }).catch(() => {});
      } else if (message.type === "error") {
        // go2rtc refused this stream over WebRTC, such as for its codec.
        if (connected) this.retry(generation);
        else this.fallBack(generation, false);
      }
    };
    socket.onclose = () => {
      // go2rtc may close the signalling socket once WebRTC is up.
      if (!connected) this.fallBack(generation);
    };
  }

  /**
   * Plays go2rtc's fMP4 at normal speed, a steady distance behind the newest
   * frame. The speed is never changed: WebKitGTK restarts its decoder on every
   * change of playbackRate, which blanks the picture for a frame or two and
   * can show a frame it has already shown. Playback starts once it is
   * `targetLag` behind. It waits to get back there when it stays UNDERRUN_S
   * closer, such as after the network stalls, and skips forward to it when it
   * stays OVERRUN_S further behind, such as after a burst of frames or when
   * the camera's clock runs fast. Nothing else moves it.
   */
  private startMse(generation: number): void {
    const { base, stream, video } = this.options;
    if (typeof MediaSource === "undefined") {
      this.retry(generation);
      return;
    }
    const source = new MediaSource();
    video.srcObject = null;
    // Playback starts when the player says, not when the webview has a frame or two.
    video.autoplay = false;
    video.src = URL.createObjectURL(source);
    const socket = new WebSocket(streamSocketUrl(base, "mse", stream));
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    const counters = openPlaybackCounter(streamKey(base, stream));
    let buffer: SourceBuffer | null = null;
    const queue: ArrayBuffer[] = [];
    let queuedBytes = 0;
    // The initial MP4 header supplies metadata rather than a frame.
    const isFrame = (chunk: ArrayBuffer) =>
      chunk.byteLength < 8 || new DataView(chunk).getUint32(4) !== 0x66747970; // ftyp

    // What the stream says about itself: its timescale and how many frames
    // its decoder holds back (H.264's largest buffer when it does not say),
    // and the gaps between its frames.
    let timescale: number | undefined;
    let holdFrames = MAX_DPB_FRAMES;
    let lastStart: number | undefined;
    const intervals: number[] = [];
    const interval = () => (intervals.length >= 3 ? median(intervals) : undefined);
    const target = () => targetLag(holdFrames, interval());

    // Frames whose turn has not come yet, by start time, to tell which ones the screen never showed.
    const due: number[] = [];
    let shown = 0;
    let dropped = 0;
    // Whether the screen has shown a frame yet, and whether the frames since the last one shown count.
    let measured = false;
    let counting = false;
    let lastPresented: number | undefined;
    const countFrame = (chunk: ArrayBuffer) => {
      counters.arrived();
      if (timescale === undefined) return;
      const start = fragmentStart(chunk, timescale);
      if (start === undefined) return;
      if (lastStart !== undefined && start - lastStart >= SAME_FRAME_S) {
        intervals.push(start - lastStart);
        if (intervals.length > INTERVALS_KEPT) intervals.shift();
      }
      if (lastStart === undefined || start - lastStart >= SAME_FRAME_S) {
        due.push(start);
        if (due.length > MAX_PENDING_FRAGMENTS) due.shift();
      }
      lastStart = start;
    };

    const counts = typeof video.requestVideoFrameCallback === "function";
    let frameCallback: number | undefined;
    const presented = (_now?: number, frame?: VideoFrameCallbackMetadata) => {
      if (!this.current(generation)) return;
      let delta = 1;
      if (frame && typeof frame.presentedFrames === "number") {
        if (lastPresented !== undefined) {
          delta = frame.presentedFrames >= lastPresented
            ? frame.presentedFrames - lastPresented
            : frame.presentedFrames > 0 ? frame.presentedFrames : 1;
        }
        lastPresented = frame.presentedFrames;
      }
      shown += delta;
      counters.presented(delta);
      const mediaTime = frame?.mediaTime;
      if (typeof mediaTime === "number" && Number.isFinite(mediaTime)) {
        // Every frame up to this one has had its turn; those the screen did not show were dropped.
        let turns = 0;
        while (due.length > 0 && due[0] <= mediaTime + SAME_FRAME_S) {
          due.shift();
          turns++;
        }
        // The first frame after starting or skipping says only where playback is.
        if (counting && turns > delta) {
          dropped += turns - delta;
          counters.dropped(turns - delta);
        }
        counting = measured = true;
      }
      frameCallback = video.requestVideoFrameCallback(presented);
    };
    if (counts) frameCallback = video.requestVideoFrameCallback(presented);

    const lag = () => {
      const ranges = video.buffered;
      return ranges && ranges.length > 0 ? ranges.end(ranges.length - 1) - video.currentTime : undefined;
    };
    this.mse = {
      lag,
      target,
      frames: () => (counts && measured ? { shown, dropped } : videoFrames(video)),
    };

    const listeners = new AbortController();
    this.disposeMse = () => {
      listeners.abort();
      counters.close();
      queue.length = 0;
      if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
      this.mse = null;
    };
    const flush = () => {
      if (!buffer || buffer.updating || queue.length === 0) return;
      try {
        const chunk = queue.shift()!;
        queuedBytes -= chunk.byteLength;
        buffer.appendBuffer(chunk);
      } catch {
        // The element's error, if any, says whether it was a decode error.
        this.retry(generation);
      }
    };

    // Playback waits until it is at its target. The first time, that is as
    // far behind as the picture it replaces, within the safe range, so a
    // swap never steps back in time.
    let waiting = true;
    let started = false;
    let replacing: number | undefined;
    let underSince: number | undefined;
    let overSince: number | undefined;
    const startAt = (goal: number) =>
      replacing === undefined
        ? goal
        : Math.min(Math.max(replacing, goal - UNDERRUN_S + SWAP_MARGIN_S), goal + OVERRUN_S - SWAP_MARGIN_S);
    const keepUp = () => {
      if (!buffer || buffer.updating || !video.buffered || video.buffered.length === 0) return;
      const end = video.buffered.end(video.buffered.length - 1);
      const goal = target();
      // Keep only the last few seconds, and always enough to skip back to the target.
      const keep = Math.max(KEEP_S, goal + OVERRUN_S + 1);
      const first = video.buffered.start(0);
      if (end - keep - first >= 2) {
        try {
          buffer.remove(first, end - keep);
        } catch {
          // Trimming is housekeeping; the next update tries again.
        }
      }
      const behind = end - video.currentTime;
      counters.lag(behind, goal, interval());
      if (waiting) {
        if (!started) {
          replacing ??= this.options.replacing?.();
          // The target needs the stream's frame interval, which a few frames give.
          if (timescale !== undefined && interval() === undefined) return;
        }
        const at = startAt(goal);
        if (behind < at) return;
        waiting = false;
        underSince = overSince = undefined;
        const fresh = !started;
        started = true;
        replacing = undefined;
        // A connection that arrives with more video than that, or whose
        // first frame is not at 0, starts at its place without a skip.
        if (fresh && (behind > at + SWAP_MARGIN_S || video.currentTime < first)) {
          video.currentTime = end - at;
          play(video);
          return;
        }
      }
      // Playback that waited, or that paused or ended at the live edge, carries on.
      if (video.paused) play(video);
      if (video.seeking) return;
      const now = performance.now();
      overSince = behind > goal + OVERRUN_S ? (overSince ?? now) : undefined;
      underSince = behind < goal - UNDERRUN_S ? (underSince ?? now) : undefined;
      // Video older than `keep` is gone, so playback that far back has to move.
      if (behind > keep || (overSince !== undefined && now - overSince >= OVERRUN_MS)) {
        overSince = undefined;
        counters.skipped();
        // Frames skipped over were not dropped.
        counting = false;
        video.currentTime = end - goal;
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
      if (typeof event.data === "string") {
        const message = parseMessage(event.data);
        if (message?.type === "mse" && !buffer) {
          const create = () => {
            if (!this.current(generation)) return;
            try {
              buffer = source.addSourceBuffer(message.value);
              buffer.mode = "segments";
              // A live stream has no end. go2rtc's fMP4 leaves the duration
              // at the buffered end, so WebKit pauses and ends playback
              // each time it catches up with the live edge.
              try {
                source.duration = Infinity;
              } catch {
                // The webview keeps its own duration; keepUp resumes playback.
              }
              buffer.addEventListener("updateend", () => {
                if (!this.current(generation)) return;
                keepUp();
                flush();
              }, { signal: listeners.signal });
              flush();
            } catch {
              this.retry(generation);
            }
          };
          if (source.readyState === "open") create();
          else source.addEventListener("sourceopen", create, { once: true, signal: listeners.signal });
        } else if (message?.type === "error") {
          this.retry(generation);
        }
        return;
      }
      // One frame, after the first message. Playback starts once it is
      // far enough behind; see keepUp.
      const chunk = event.data as ArrayBuffer;
      if (queuedBytes + chunk.byteLength > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_FRAGMENTS) {
        // A fresh connection supplies the headers and keyframe needed to resume.
        this.retry(generation);
        return;
      }
      if (isFrame(chunk)) countFrame(chunk);
      else {
        const track = parseInit(chunk);
        if (track) {
          timescale = track.timescale;
          holdFrames = track.holdFrames ?? MAX_DPB_FRAMES;
        }
      }
      queuedBytes += chunk.byteLength;
      queue.push(chunk);
      flush();
    };
    socket.onclose = () => this.retry(generation);
  }

  private teardown(): void {
    this.generation++;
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

/** The element has a picture: HAVE_CURRENT_DATA or better. */
const HAVE_CURRENT_DATA = 2;

/**
 * How far decoding has got: the decoded-frame count when the webview
 * reports one, since the play position can move with nothing decoded, and
 * the play position only where that API is missing.
 */
function progress(video: HTMLVideoElement): number {
  return videoFrames(video)?.shown ?? video.currentTime;
}

/** Whether a frame has been decoded. */
function decoded(video: HTMLVideoElement): boolean {
  const frames = videoFrames(video);
  return frames ? frames.shown > 0 : video.readyState >= HAVE_CURRENT_DATA;
}

/**
 * Whether the picture moved between two checks. A decoded-frame count that
 * went back to a smaller number was reset by the webview (after a seek), and
 * counts as movement once it is counting again. An element without a
 * current picture never moves.
 */
function moved(video: HTMLVideoElement, last: number, now: number): boolean {
  if (video.readyState < HAVE_CURRENT_DATA) return false;
  return now > last || (now < last && now > 0);
}

/** Starts the video; a refused autoplay leaves the snapshot showing. */
function play(video: HTMLVideoElement): void {
  try {
    void video.play()?.catch(() => {});
  } catch {
    // The webview cannot play here; the next connection tries again.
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
    // Not a message go2rtc sends; ignore it.
  }
  return null;
}
