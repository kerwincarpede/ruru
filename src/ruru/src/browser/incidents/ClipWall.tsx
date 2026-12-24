import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { IncidentDetail } from "../../app/api";
import { fileReady, Gone, SignedOut } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import Name from "../../ui/Name";
import { useKeys } from "../keys";
import PlayBar from "./PlayBar";
import { columnsFor, nextGood, paceOf, partsAt, realAt, reelOf, timeAt, type Pace, type Piece } from "./reel";
import { between } from "./timeline";
import { usePlayKeys } from "./usePlayKeys";

const AT_ONCE = 3;
const SOON = 8;
const PATIENCE = 15;
const FAILED_FOR = 2;
const LONGEST_STEP = 0.25;
const SIDE_BY_SIDE = 1.2;

type Found = "ready" | { text: string; gone: boolean };

interface ClipWallProps {
  detail: IncidentDetail;
  start: { clip: number };
  speed: number;
  onSpeed: (speed: number) => void;
  onShown: (clips: number[]) => void;
  onClose: () => void;
}

interface Clock {
  time: number;
  playing: boolean;
}

const failed = (found: Found | undefined) => found !== undefined && found !== "ready";

function useFound(pieces: Piece[], onClose: () => void) {
  const [found, setFound] = useState<Record<number, Found | undefined>>({});
  const asked = useRef<AbortController>(null);
  const get = useCallback(
    async ({ clip, address }: Piece, signal: AbortSignal) => {
      const tell = (next: Found) => setFound((now) => ({ ...now, [clip]: next }));
      try {
        await fileReady(address, signal);
        tell("ready");
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof SignedOut) return onClose();
        tell({ text: message(error), gone: error instanceof Gone });
      }
    },
    [onClose],
  );
  useEffect(() => {
    const asking = new AbortController();
    asked.current = asking;
    const left = [...pieces].sort((a, b) => a.from - b.from);
    const work = async () => {
      for (let next = left.shift(); next && !asking.signal.aborted; next = left.shift()) await get(next, asking.signal);
    };
    for (let worker = 0; worker < AT_ONCE; worker += 1) void work();
    return () => asking.abort();
  }, [pieces, get]);
  const again = (piece: Piece) => {
    setFound((now) => ({ ...now, [piece.clip]: undefined }));
    if (asked.current) void get(piece, asked.current.signal);
  };
  const broken = useCallback((clip: number) => setFound((now) => ({ ...now, [clip]: { text: "This browser can’t play the clip.", gone: false } })), []);
  return { found, again, broken };
}

function useLarger() {
  const root = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const look = () => setFull(document.fullscreenElement?.contains(root.current) ?? false);
    look();
    document.addEventListener("fullscreenchange", look);
    return () => document.removeEventListener("fullscreenchange", look);
  }, []);
  const larger = full || over;
  const toggle = () => {
    if (larger) {
      setOver(false);
      if (full) void document.exitFullscreen();
    } else if (root.current?.requestFullscreen) root.current.requestFullscreen().catch(() => setOver(true));
    else setOver(true);
  };
  return { root, larger, over, toggle };
}

interface FilmProps {
  clip: number;
  src: string;
  label: string;
  keep: (clip: number, video: HTMLVideoElement | null) => void;
  onError: (clip: number) => void;
}

const Film = memo(function Film({ clip, src, label, keep, onError }: FilmProps) {
  const video = useCallback((element: HTMLVideoElement | null) => keep(clip, element), [clip, keep]);
  return <video ref={video} src={src} aria-label={label} preload="auto" muted playsInline onError={() => onError(clip)} />;
});

export default function ClipWall({ detail, start, speed, onSpeed, onShown, onClose }: ClipWallProps) {
  const [{ events, reel }] = useState(() => ({ events: detail.events, reel: reelOf(detail) }));
  const { found, again, broken } = useFound(reel.pieces, onClose);
  const { root, larger, over, toggle: enlarge } = useLarger();
  const clock = useRef<Clock>({ time: 0, playing: true });
  const [{ time, playing }, setShown] = useState<Clock>({ time: 0, playing: true });
  const [chosen, setChosen] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const grid = useRef<HTMLDivElement>(null);
  const videos = useRef(new Map<number, HTMLVideoElement>());
  const latest = useRef({ speed, found });
  useEffect(() => {
    latest.current = { speed, found };
  });

  useEffect(() => {
    const span = reel.spans.find(({ clip }) => clip === start.clip);
    clock.current = { time: span ? timeAt(reel, span.from) : 0, playing: true };
  }, [reel, start]);

  useEffect(() => {
    const waited = new Map<number, number>();
    let failing = 0;
    let last = performance.now();
    const turn = (at: number) => {
      const passed = between((at - last) / 1000, 0, LONGEST_STEP);
      last = at;
      const now = clock.current;
      const { speed: rate, found: known } = latest.current;
      const bad = (clip: number) => failed(known[clip]);
      const real = realAt(reel, now.time);
      const active = partsAt(reel, reel.pieces, now.time);
      const good = active.filter(({ clip }) => !bad(clip));
      const paces = new Map<number, Pace>();
      for (const { clip, starts } of good) {
        const video = videos.current.get(clip);
        const want = real - starts;
        const pace = video ? paceOf({ want, now: video.currentTime, length: video.duration, ready: video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA, seeking: video.seeking, speed: rate }) : "wait";
        if (video && pace === "seek") video.currentTime = want;
        paces.set(clip, pace);
      }
      const behind = [...paces].filter(([, pace]) => pace !== "go" && pace !== "rest").map(([clip]) => clip);
      for (const clip of [...waited.keys()]) if (!behind.includes(clip)) waited.delete(clip);
      if (now.playing) for (const clip of behind) waited.set(clip, (waited.get(clip) ?? 0) + passed);
      const held = behind.length > 0 && (behind.length === paces.size || behind.some((clip) => (waited.get(clip) ?? 0) < PATIENCE));

      for (const [clip, video] of videos.current) {
        const pace = paces.get(clip);
        const runs = now.playing && pace !== undefined && pace !== "rest" && !(held && pace === "go");
        if (video.playbackRate !== rate) video.playbackRate = rate;
        if (!runs && !video.paused) video.pause();
        if (runs && video.paused) {
          video.play()?.catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "NotAllowedError") clock.current.playing = false;
          });
        }
      }

      failing = now.playing && good.length === 0 ? failing + passed : 0;
      if (failing > FAILED_FOR) {
        now.time = nextGood(reel, now.time, bad);
        failing = 0;
      } else if (now.playing && !held && good.length > 0) now.time += passed * rate;
      if (now.time >= reel.length) {
        now.time = reel.length;
        now.playing = false;
      }
      setShown((was) => (was.time === now.time && was.playing === now.playing ? was : { ...now }));
      frame = requestAnimationFrame(turn);
    };
    let frame = requestAnimationFrame(turn);
    return () => cancelAnimationFrame(frame);
  }, [reel]);

  useLayoutEffect(() => {
    const box = grid.current;
    if (!box) return;
    const fit = () => setSize({ width: box.clientWidth, height: box.clientHeight });
    fit();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    sizes?.observe(box);
    return () => sizes?.disconnect();
  }, []);

  const shown = partsAt(reel, reel.spans, time)
    .map(({ clip }) => clip)
    .join(" ");
  useEffect(() => onShown(shown.split(" ").map(Number)), [shown, onShown]);

  const seek = (to: number) => {
    clock.current.time = between(to, 0, reel.length);
  };
  const active = partsAt(reel, reel.pieces, time);
  const toggle = () => {
    const now = clock.current;
    if (!now.playing && now.time >= reel.length) now.time = 0;
    now.playing = !now.playing;
    if (now.playing) for (const { clip } of active) void videos.current.get(clip)?.play()?.catch(() => {});
  };
  const keep = useCallback((clip: number, video: HTMLVideoElement | null) => {
    if (video) videos.current.set(clip, video);
    else videos.current.delete(clip);
  }, []);
  usePlayKeys({ now: time, length: reel.length, onToggle: toggle, onSeek: seek });
  useKeys({ f: enlarge, Escape: larger ? enlarge : onClose });

  const large = active.length > 1 && active.some(({ camera }) => camera === chosen) ? chosen : null;
  const beside = size.width >= size.height * SIDE_BY_SIDE;
  const layout = { "--clipwall-columns": columnsFor(active.length, size), "--clipwall-others": active.length - 1 } as CSSProperties;
  return (
    <div ref={root} className={over ? "clipwall is-over" : "clipwall"} role="group" aria-label="All clips">
      <div ref={grid} className={["clipwall-grid", large && (beside ? "is-beside" : "is-above")].filter(Boolean).join(" ")} style={layout}>
        {reel.pieces.map((piece) => {
          const { clip, camera } = piece;
          const state = found[clip];
          const on = active.includes(piece);
          const soon = timeAt(reel, piece.from) - time;
          if (!on && (state !== "ready" || soon < 0 || soon > SOON * speed)) return null;
          const name = cameraLabel(camera);
          return (
            <div key={clip} className={camera === large ? "clipwall-tile is-large" : "clipwall-tile"} hidden={!on}>
              {state === "ready" ? (
                <Film clip={clip} src={piece.address} label={`Clip from ${name}`} keep={keep} onError={broken} />
              ) : (
                <div className="clipwall-state">
                  {state ? <p role="alert">{state.text}</p> : <p role="status">Getting the clip from Frigate…</p>}
                </div>
              )}
              {active.length > 1 && <button type="button" className="clipwall-press" aria-label={`${name} larger`} aria-pressed={camera === large} title={camera === large ? "Show all the same size" : `Make ${name} larger`} onClick={() => setChosen(camera === large ? null : camera)} />}
              <div className="clipwall-what">
                <Name>{name}</Name>
                <span>{events[clip].what}</span>
              </div>
              {state && state !== "ready" && !state.gone && (
                <Button
                  className="clipwall-again"
                  onClick={() => {
                    clock.current = { time: timeAt(reel, piece.from), playing: true };
                    again(piece);
                  }}
                >
                  Try again
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <PlayBar what="clips" playing={playing} now={time} length={reel.length} at={exactClock(realAt(reel, time))} speed={speed} onToggle={toggle} onSeek={seek} onSpeed={onSpeed}>
        <IconButton icon="full-screen" label="Larger" hint={larger ? "Make the clips smaller (F)" : "Make the clips larger (F)"} kind="flat" pressed={larger} onClick={enlarge} />
        <IconButton icon="close" label="Close the clips" hint="Close (Esc)" kind="flat" onClick={onClose} />
      </PlayBar>
    </div>
  );
}
