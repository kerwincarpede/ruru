import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { CameraActivity } from "../app/api";
import { cameraLabel, snapshotUrl, type Camera } from "../app/frigate";
import { FAILURE_MEMORY_MS, Go2rtcPlayer, isUndecodable, type PlayerState } from "./player";
import { AUTO_SETTLE_MS, automaticStream, knownWidth, recordWidth, type StreamKind } from "./streams";
import { objectChip } from "./activity";
import Owl from "../app/Owl";
import TileDiagnostics from "./TileDiagnostics";
import { useLasting } from "../app/useLasting";
import { IconButton } from "../ui/Button";
import Name from "../ui/Name";

interface TileProps {
  base: string;
  camera: Camera;
  choice?: StreamKind;
  preferMain?: boolean;
  live: boolean;
  maximised?: boolean;
  takeover?: boolean;
  resting?: boolean;
  savedWidth?: number;
  reconnect?: number;
  refresh?: number;
  editing?: boolean;
  streamInfo?: boolean;
  activity?: CameraActivity;
  onOpen?: () => void;
  onHide?: () => void;
  onAutomatic?: (stream: StreamKind) => void;
  onProblem?: (problem: boolean, playing: boolean) => void;
  onPlaying?: () => void;
  onReconnecting?: (reconnecting: boolean) => void;
}

export const PROBLEM_AFTER_MS = 30_000;
export const KEEP_FROZEN_MS = 30_000;
export const HANDOVER_RETIRE_MS = 250;
const HANDOVER_FRAMES = 2;

const hasVideoFrameCallback = () =>
  typeof HTMLVideoElement !== "undefined" && typeof HTMLVideoElement.prototype.requestVideoFrameCallback === "function";

const showing = (state: PlayerState) => state === "playing" || state === "stalled";
const healthy = (state: PlayerState) => state === "playing" || state === "ready";

function usePlayer(video: RefObject<HTMLVideoElement | null>, base: string, stream: string | null, live: boolean, resting: boolean, reconnect: number, onState: (state: PlayerState, player: Go2rtcPlayer) => void, replacing: () => number | undefined) {
  const [state, setState] = useState<PlayerState>("connecting");
  const [connection, setConnection] = useState(0);
  const connectionRef = useRef(0);
  const player = useRef<Go2rtcPlayer | null>(null);
  const report = useRef(onState);
  const behind = useRef(replacing);
  useEffect(() => {
    report.current = onState;
    behind.current = replacing;
  });
  useEffect(() => {
    const element = video.current;
    if (!live || !element || !stream) return;
    const created: Go2rtcPlayer = new Go2rtcPlayer({
      base,
      stream,
      video: element,
      onState: (next) => {
        if (next === "connecting" || next === "retrying" || next === "failed") {
          setConnection(++connectionRef.current);
        }
        report.current(next, created);
        setState(next);
      },
      replacing: () => behind.current(),
    });
    player.current = created;
    created.start();
    return () => {
      player.current = null;
      created.stop();
      setState("connecting");
    };
  }, [video, base, stream, live, reconnect]);
  useEffect(() => {
    player.current?.rest(resting);
  }, [resting, video, base, stream, live, reconnect]);
  return { state, player, connection, connectionRef };
}

function useDeviceWidth(tile: RefObject<HTMLElement | null>, savedWidth?: number): number | null {
  const fixed = savedWidth !== undefined;
  const [measured, setMeasured] = useState<number | null>(() => (typeof ResizeObserver === "undefined" ? 0 : null));
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1);
  const desiredWidth = savedWidth === undefined ? null : Math.round(savedWidth * ratio);
  const [settledWidth, setSettledWidth] = useState(desiredWidth);
  useEffect(() => {
    if (desiredWidth === settledWidth) return;
    const timer = setTimeout(() => setSettledWidth(desiredWidth), AUTO_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [desiredWidth, settledWidth]);
  useEffect(() => {
    if (fixed) {
      const onResize = () => setRatio(window.devicePixelRatio || 1);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }
    const element = tile.current?.parentElement ?? tile.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first = true;
    const measure = () => setMeasured(Math.round(element.getBoundingClientRect().width * (window.devicePixelRatio || 1)));
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(measure, AUTO_SETTLE_MS);
    };
    const observer = new ResizeObserver(() => {
      if (!first) return settle();
      first = false;
      measure();
    });
    observer.observe(element);
    window.addEventListener("resize", settle);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("resize", settle);
    };
  }, [tile, fixed]);
  return fixed ? (settledWidth ?? desiredWidth) : measured;
}

function onWindowResize(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

const windowWidth = () => window.innerWidth * (window.devicePixelRatio || 1);

function useClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const tick = useCallback(() => {
    const current = Date.now();
    setNow(current);
    return current;
  }, []);
  return [now, tick] as const;
}

type Slots = { front: 0 | 1; streams: [string | null, string | null]; retiring: boolean; handover: number };

function lagInFront(slot: 0 | 1, front: RefObject<0 | 1>, players: RefObject<RefObject<Go2rtcPlayer | null>[]>): number | undefined {
  return front.current === slot ? undefined : players.current[front.current]?.current?.lag();
}

export default function Tile({ base, camera, choice, preferMain = false, live, maximised = false, takeover = false, resting = false, savedWidth, reconnect = 0, refresh = 0, editing = false, streamInfo = false, activity, onOpen, onHide, onAutomatic, onProblem, onPlaying, onReconnecting }: TileProps) {
  const figure = useRef<HTMLElement>(null);
  const videoA = useRef<HTMLVideoElement>(null);
  const videoB = useRef<HTMLVideoElement>(null);
  const videos = [videoA, videoB] as const;
  const freeze = useRef<HTMLCanvasElement>(null);
  const label = cameraLabel(camera.name);
  const nameOf = (kind: StreamKind) => (kind === "main" ? camera.mainStream : camera.subStream);

  const useWindowWidth = maximised && !takeover && !preferMain;
  const measured = useDeviceWidth(figure, savedWidth);
  const [subWidth, setSubWidth] = useState(() => knownWidth(base, camera.subStream));
  const fullWidth = useSyncExternalStore(onWindowResize, () => (useWindowWidth ? windowWidth() : 0));
  const width = useWindowWidth ? fullWidth : (measured ?? 0);
  const [automatic, setAutomatic] = useState<StreamKind>(() => automaticStream(width, subWidth));
  const nextAutomatic = automaticStream(width, subWidth, automatic);
  if (nextAutomatic !== automatic) setAutomatic(nextAutomatic);
  const effectiveAutomatic = preferMain ? "main" : automatic;
  useEffect(() => { onAutomatic?.(effectiveAutomatic); }, [effectiveAutomatic, onAutomatic]);

  const wanted = preferMain ? "main" : choice ?? automatic;
  const other: StreamKind = wanted === "main" ? "sub" : "main";
  const twoStreams = camera.mainStream !== camera.subStream;
  const fallback = twoStreams && isUndecodable(base, nameOf(wanted)) && !isUndecodable(base, nameOf(other));
  const [, checkAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!fallback) return;
    const timer = setTimeout(checkAgain, FAILURE_MEMORY_MS);
    return () => clearTimeout(timer);
  }, [fallback]);
  const chosen = measured === null && !useWindowWidth && !preferMain ? null : nameOf(fallback ? other : wanted);

  const [frozenAt, setFrozenAt] = useState<number | null>(null);
  const [frozen, setFrozen] = useState(false);
  const [clock, tick] = useClock(frozenAt !== null && live);
  const front = useRef<0 | 1>(0);
  const onState = useCallback((slot: 0 | 1, state: PlayerState, player: Go2rtcPlayer) => {
    if (slot !== front.current) return;
    if (healthy(state)) {
      setFrozenAt(null);
      setFrozen(false);
      return;
    }
    if (state !== "stalled" && state !== "retrying" && state !== "failed") return;
    const lastFrame = player.lastFrameAt();
    if (lastFrame !== undefined) setFrozenAt(lastFrame);
    const now = tick();
    if (state !== "retrying" || lastFrame === undefined || now - lastFrame >= KEEP_FROZEN_MS) return;
    const video = slot === 0 ? videoA.current : videoB.current;
    const canvas = freeze.current;
    if (!video || !canvas || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    const bounds = video.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const scale = Math.min(1, bounds.width * ratio / video.videoWidth, bounds.height * ratio / video.videoHeight);
    if (scale <= 0) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (typeof context.getImageData === "function") {
      try {
        const alpha = context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data[3];
        if (alpha === 0) {
          canvas.width = 0;
          canvas.height = 0;
          setFrozen(false);
          return;
        }
      } catch {
      }
    }
    setFrozen(true);
  }, [tick]);

  const [slots, setSlots] = useState<Slots>({ front: 0, streams: [null, null], retiring: false, handover: 0 });
  const playerRefs = useRef<RefObject<Go2rtcPlayer | null>[]>([]);
  const playerStates = useRef<PlayerState[]>([]);
  const behindFrontA = useCallback(() => lagInFront(0, front, playerRefs), []);
  const behindFrontB = useCallback(() => lagInFront(1, front, playerRefs), []);
  const a = usePlayer(videoA, base, slots.streams[0], live, resting, reconnect, (state, player) => onState(0, state, player), behindFrontA);
  const b = usePlayer(videoB, base, slots.streams[1], live, resting, reconnect, (state, player) => onState(1, state, player), behindFrontB);
  const players = [a, b] as const;
  useEffect(() => {
    playerRefs.current = [a.player, b.player];
    playerStates.current = [a.state, b.state];
  });
  const back = slots.front === 0 ? 1 : 0;
  const frontState = players[slots.front].state;
  const frontStream = slots.streams[slots.front];
  const backStream = slots.streams[back];
  const settled = resting && frontState !== "failed" && (frontStream === camera.mainStream || frontStream === camera.subStream);
  const target = settled ? frontStream : chosen;
  const { state: backState, connection, connectionRef } = players[back];
  const [painted, setPainted] = useState<{ handover: number; reconnect: number; connection: number } | null>(null);
  const backReady = !hasVideoFrameCallback() ||
    (painted?.handover === slots.handover && painted.reconnect === reconnect && painted.connection === connection);
  const set = (frontNext: string | null, backNext: string | null, which = slots.front, retiring = false): Slots => {
    const streams: Slots["streams"] = which === 0 ? [frontNext, backNext] : [backNext, frontNext];
    return { front: which, streams, retiring, handover: slots.handover + 1 };
  };
  let next = slots;
  if (target !== frontStream) {
    if (backStream === target && !slots.retiring && live && showing(frontState) && backState === "playing" && backReady) {
      next = set(target, frontStream, back, true);
    } else if (backStream === target && (!live || !showing(frontState))) {
      next = set(target, null, back, false);
    } else if (!live || !showing(frontState)) {
      next = set(target, null, slots.front, false);
    } else if (backStream !== target || slots.retiring) {
      next = set(frontStream, target, slots.front, false);
    }
  } else if (backStream !== null && (!slots.retiring || !live || !showing(frontState))) {
    next = set(frontStream, null, slots.front, false);
  }
  if (next !== slots) setSlots(next);
  useEffect(() => {
    front.current = slots.front;
    if (playerStates.current[slots.front] !== "playing") return;
    setFrozenAt(null);
    setFrozen(false);
  }, [slots.front]);

  const incoming = !slots.retiring && backStream !== null && backStream === target && live &&
    backState !== "retrying" && backState !== "failed";
  const backVideo = back === 0 ? videoA : videoB;
  useEffect(() => {
    if (!incoming) return;
    const video = backVideo.current;
    if (!video || typeof video.requestVideoFrameCallback !== "function") return;
    let cancelled = false;
    let frames = 0;
    let handle: number | null = null;
    const handover = slots.handover;
    const onFrame = () => {
      handle = null;
      if (cancelled || connection !== connectionRef.current) return;
      frames += 1;
      if (frames >= HANDOVER_FRAMES) {
        setPainted({ handover, reconnect, connection });
      } else {
        handle = video.requestVideoFrameCallback(onFrame);
      }
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => {
      cancelled = true;
      if (handle !== null && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(handle);
      }
    };
  }, [incoming, backVideo, slots.handover, reconnect, connection, connectionRef]);

  useEffect(() => {
    if (!slots.retiring) return;
    const timer = setTimeout(() => {
      setSlots((current) => {
        if (!current.retiring) return current;
        const streams: Slots["streams"] = current.front === 0 ? [current.streams[0], null] : [null, current.streams[1]];
        return { front: current.front, streams, retiring: false, handover: current.handover + 1 };
      });
    }, HANDOVER_RETIRE_MS);
    return () => clearTimeout(timer);
  }, [slots.retiring, slots.front]);

  const playing = live && showing(frontState);
  const stale = live && frozenAt !== null && !healthy(frontState) && frontState !== "failed";
  const age = frozenAt === null ? 0 : Math.max(0, Math.round((clock - frozenAt) / 1000));
  const attempt = `${base}\n${frontStream}\n${reconnect}`;
  const [broken, setBroken] = useState<string | null>(null);
  if (frontState === "failed" && broken === null) setBroken(attempt);
  else if (broken !== null && (frontState === "playing" || (broken !== attempt && frontState !== "failed"))) setBroken(null);
  const failed = live && broken === attempt;
  let status: string | null = null;
  if (failed) status = "Can't play this stream";
  else if (stale) status = `${frontState === "stalled" ? "Frozen" : "Reconnecting"} · ${age} s old`;
  else if (live && frontState === "retrying") status = "Reconnecting…";

  const [troubled, setTroubled] = useState(false);
  const troubleNow = live && !healthy(frontState) && (troubled || frontState === "stalled" || frontState === "retrying");
  if (troubled !== troubleNow) setTroubled(troubleNow);
  const reconnecting = troubleNow && !failed;
  const lastingTrouble = useLasting(reconnecting, PROBLEM_AFTER_MS);
  const problem = failed || lastingTrouble;
  const held = playing || (stale && frozen);
  const recent = frozenAt !== null && clock - frozenAt < KEEP_FROZEN_MS;
  const keepFrozen = live && recent && !failed && frontState !== "playing";
  if (frozen && !keepFrozen) setFrozen(false);
  useEffect(() => {
    const canvas = freeze.current;
    if (!keepFrozen && canvas?.width) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [keepFrozen]);
  const lost = reconnecting && !(held && recent);
  if (lost) status = null;
  const reportProblem = useRef(onProblem);
  useEffect(() => {
    reportProblem.current = onProblem;
  });
  const reportReconnecting = useRef(onReconnecting);
  useEffect(() => {
    reportReconnecting.current = onReconnecting;
  });
  useEffect(() => {
    reportReconnecting.current?.(reconnecting);
  }, [reconnecting]);
  const reportPlaying = useRef(onPlaying);
  useEffect(() => {
    reportPlaying.current = onPlaying;
  });
  const connected = playing || (live && frontState === "ready");
  useEffect(() => {
    if (connected) reportPlaying.current?.();
  }, [connected]);
  const moving = healthy(frontState) && !failed;
  useEffect(() => {
    if (live) reportProblem.current?.(problem, moving);
  }, [live, problem, moving]);

  const onSize = (slot: 0 | 1) => () => {
    const video = videos[slot].current;
    if (video && slots.streams[slot] === camera.subStream && video.videoWidth) {
      recordWidth(base, camera.subStream, video.videoWidth);
      setSubWidth(video.videoWidth);
    }
  };

  const [snapshot, setSnapshot] = useState(refresh);
  if (!playing && snapshot !== refresh) setSnapshot(refresh);
  const [noSnapshot, setNoSnapshot] = useState(false);
  const waiting = noSnapshot && !playing && !(stale && frozen) && !lost;
  const objects = Object.entries(activity?.objects ?? {}).filter(([, count]) => count > 0);
  const alert = activity?.review === "alert";
  const className = ["tile", playing && "is-playing", stale && "is-stale", reconnecting && "is-reconnecting", lost && "is-lost", maximised && "is-maximised", editing && "is-editing", activity?.motion && "has-motion", alert && "is-alert"].filter(Boolean).join(" ");
  return (
    <figure ref={figure} className={className} aria-label={label} data-camera={camera.name} onDoubleClick={editing ? undefined : onOpen}>
      <img className="tile-snapshot" src={`${snapshotUrl(base, camera.name)}${snapshot ? `?t=${snapshot}` : ""}`} alt="" draggable={false} onLoad={() => setNoSnapshot(false)} onError={() => setNoSnapshot(true)} />
      {waiting && (
        <div className="tile-waiting">
          <Owl mood="dim" className="on-wall" />
          Waiting for a picture
        </div>
      )}
      <canvas ref={freeze} width={0} height={0} className={`tile-freeze${stale && frozen && !playing && !lost ? " is-shown" : ""}`} aria-hidden="true" />
      {lost && (
        <div className="tile-waiting tile-lost">
          <Owl mood="searching" className="on-wall" />
          Reconnecting…
        </div>
      )}
      <div className="tile-videos">
        {([0, 1] as const).map((slot) => (
          <video
            key={slot}
            ref={videos[slot]}
            className={`tile-video${slot === slots.front ? " is-front" : slots.retiring && slots.streams[slot] !== null ? " is-retiring" : ""}`}
            data-stream={slots.streams[slot] ?? undefined}
            muted
            playsInline
            autoPlay
            onLoadedMetadata={onSize(slot)}
            onResize={onSize(slot)}
          />
        ))}
      </div>
      {streamInfo && live && frontStream && (
        <TileDiagnostics key={`${base}/${frontStream}`} player={players[slots.front].player} video={videos[slots.front]} stream={frontStream} state={frontState} />
      )}
      {fallback && (
        <span className="tile-badge">
          {wanted === "main" ? "Main" : "Sub"} stream can't play · showing {other} stream
        </span>
      )}
      {objects.length > 0 && (
        <ul className="tile-objects" aria-label="Objects in view">
          {objects.map(([object, count]) => (
            <li key={object} className="tile-chip">
              {objectChip(object, count)}
            </li>
          ))}
        </ul>
      )}
      <figcaption className="tile-name">
        <Name oneLine within=".tile">
          {label}
        </Name>
        {alert && <span className="tile-status"> · Alert</span>}
        {status && <span className="tile-status"> · {status}</span>}
      </figcaption>
      {editing && onHide && (
        <IconButton icon="eye-off" label={`Hide ${label}`} className="tile-hide" onClick={onHide} />
      )}
    </figure>
  );
}
