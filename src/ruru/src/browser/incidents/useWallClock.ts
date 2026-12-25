import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { nextGood, paceOf, partsAt, realAt, timeAt, type Pace, type Reel } from "./reel";
import { between } from "./timeline";

const PATIENCE = 15;
const FAILED_FOR = 2;
const LONGEST_STEP = 0.25;
const READY_AT = 0.5;

export interface Clock {
  time: number;
  playing: boolean;
}

interface WallClock {
  reel: Reel;
  speed: number;
  first?: () => Clock;
  bad?: (clip: number) => boolean;
  jump?: (time: number) => number | null;
}

const never = () => false;
const nowhere = () => null;

export function useWallClock({ reel, speed, first = () => ({ time: 0, playing: true }), bad = never, jump = nowhere }: WallClock) {
  const [shown, setShown] = useState<Clock>(first);
  const clock = useRef<Clock>({ ...shown });
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const latest = useRef({ speed, bad, jump });
  useEffect(() => {
    latest.current = { speed, bad, jump };
  });

  const moved = useRef(false);
  const before = useRef(reel);
  const aimed = useRef<((reel: Reel) => number) | null>(null);
  useLayoutEffect(() => {
    const was = before.current;
    if (was === reel) return;
    before.current = reel;
    const { time: at, playing } = clock.current;
    const ended = at >= was.length;
    const time = aimed.current?.(reel) ?? timeAt(reel, realAt(was, at));
    moved.current ||= aimed.current !== null;
    aimed.current = null;
    const over = time >= reel.length;
    clock.current = { time: over && !ended ? 0 : time, playing: playing || (ended && !over) };
    setShown({ ...clock.current });
  }, [reel]);

  useEffect(() => {
    const waited = new Map<string, number>();
    let due = new Set<string>();
    let failing = 0;
    let last = performance.now();
    const turn = (at: number) => {
      const passed = between((at - last) / 1000, 0, LONGEST_STEP);
      last = at;
      const now = clock.current;
      const { speed: rate, bad: isBad, jump: over } = latest.current;
      const to = now.playing ? over(now.time) : null;
      if (to !== null) now.time = to;
      const real = realAt(reel, now.time);
      const active = partsAt(reel, reel.pieces, now.time);
      const good = active.filter(({ clip }) => !isBad(clip));
      const paces = new Map<string, Pace>();
      if (moved.current) due = new Set(good.map(({ key }) => key));
      moved.current = false;
      for (const { key, starts } of good) {
        const video = videos.current.get(key);
        const want = real - starts;
        const near = video ? paceOf({ want, now: video.currentTime, length: video.duration, ready: video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA, seeking: video.seeking, speed: rate }) : "wait";
        const pace = due.has(key) && (near === "go" || near === "catch" || near === "rest") ? "seek" : near;
        if (video && pace === "seek") {
          video.currentTime = want;
          due.delete(key);
        }
        paces.set(key, pace);
      }
      const behind = [...paces].filter(([, pace]) => pace !== "go" && pace !== "rest").map(([key]) => key);
      for (const key of [...waited.keys()]) if (!behind.includes(key)) waited.delete(key);
      if (now.playing) for (const key of behind) waited.set(key, (waited.get(key) ?? 0) + passed);
      const held = behind.length > 0 && (behind.length === paces.size || behind.some((key) => (waited.get(key) ?? 0) < PATIENCE));

      for (const [key, video] of videos.current) {
        const pace = paces.get(key);
        const runs = now.playing && pace !== undefined && pace !== "rest" && !(held && pace === "go");
        if (video.playbackRate !== rate) video.playbackRate = rate;
        if (!runs && !video.paused) video.pause();
        if (runs && video.paused) {
          video.play()?.catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "NotAllowedError") clock.current.playing = false;
          });
        }
        if (pace !== undefined || video.readyState < HTMLMediaElement.HAVE_METADATA || video.seeking) continue;
        const next = reel.pieces.filter((piece) => piece.key === key && piece.from > real).sort((a, b) => a.from - b.from)[0];
        if (next && Math.abs(video.currentTime - (next.from - next.starts)) > READY_AT) video.currentTime = next.from - next.starts;
      }

      failing = now.playing && good.length === 0 ? failing + passed : 0;
      if (failing > FAILED_FOR) {
        now.time = nextGood(reel, now.time, isBad);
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

  const go = useCallback((time: number, playing = clock.current.playing) => {
    clock.current = { time, playing };
    setShown({ time, playing });
  }, []);
  const aim = useCallback(
    (find: (reel: Reel) => number, changes: boolean) => {
      aimed.current = changes ? find : null;
      moved.current = !changes;
      go(changes ? clock.current.time : find(before.current), true);
    },
    [go],
  );
  const seek = (to: number) => {
    moved.current = true;
    go(between(to, 0, reel.length));
  };
  const toggle = () => {
    const now = clock.current;
    if (!now.playing && now.time >= reel.length) {
      now.time = 0;
      moved.current = true;
    }
    go(now.time, !now.playing);
    if (clock.current.playing) for (const { key } of partsAt(reel, reel.pieces, now.time)) void videos.current.get(key)?.play()?.catch(() => {});
  };
  const keep = useCallback((key: string, video: HTMLVideoElement | null) => {
    if (video) videos.current.set(key, video);
    else videos.current.delete(key);
  }, []);
  return { ...shown, go, aim, seek, toggle, keep };
}
