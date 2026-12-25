import { useEffect, useSyncExternalStore, type RefObject } from "react";
import { EDGE } from "./scene";
import { clamp } from "./time";

const LONGEST = 0.1;
const JUST = 0.005;
const ON_IT = 0.02;

export const SPEEDS = [1, 2, 4, 0.5];

export interface Playing {
  play: number;
  total: number;
  playing: boolean;
  speed: number;
}

interface Tape {
  total: number;
  stops: number[];
  live: boolean;
}

export function createPlayer() {
  let now: Playing = { play: 0, total: 1, playing: false, speed: 1 };
  let tape: Tape = { total: 1, stops: [], live: false };
  let touched = 0;
  let frame = 0;
  let before: number | null = null;
  const listeners = new Set<() => void>();

  const moving = () => now.playing || (tape.live && now.play >= tape.total - EDGE);
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const run = () => {
    if (frame === 0 && listeners.size > 0 && moving() && !document.hidden) frame = requestAnimationFrame(tick);
  };
  const rest = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    before = null;
  };
  const tick = (wall: number) => {
    frame = 0;
    const passed = before === null ? 0 : Math.min(LONGEST, (wall - before) / 1000);
    before = wall;
    if (now.playing) {
      const play = Math.min(tape.total, now.play + passed * now.speed);
      now = { ...now, play, playing: play < tape.total };
    }
    tell();
    if (moving()) run();
    else before = null;
  };
  const put = (more: Partial<Playing>) => {
    now = { ...now, ...more };
    if (!moving()) rest();
    tell();
    run();
  };
  const onHidden = () => (document.hidden ? rest() : run());

  return {
    now: () => now,
    touched: () => touched,
    subscribe: (listener: () => void) => {
      if (listeners.size === 0) document.addEventListener("visibilitychange", onHidden);
      listeners.add(listener);
      run();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        rest();
        document.removeEventListener("visibilitychange", onHidden);
      };
    },
    load: (next: Tape, play: number, playing = now.playing) => {
      tape = next;
      put({ total: next.total, play: clamp(play, 0, next.total), playing });
    },
    toggle: () => {
      touched += 1;
      if (now.playing) put({ playing: false });
      else put({ playing: true, play: now.play >= tape.total - LONGEST ? 0 : now.play });
    },
    play: () => {
      touched += 1;
      put({ playing: true });
    },
    pause: () => {
      touched += 1;
      put({ playing: false });
    },
    seek: (play: number) => {
      touched += 1;
      put({ playing: false, play: clamp(play, 0, tape.total) });
    },
    step: (by: 1 | -1) => {
      touched += 1;
      const { play } = now;
      const next = by === 1 ? tape.stops.find((stop) => stop > play + ON_IT) : tape.stops.findLast((stop) => stop < play - ON_IT);
      put({ playing: false, play: next === undefined ? (by === 1 ? tape.total : 0) : Math.min(tape.total, next + JUST) });
    },
    faster: () => put({ speed: SPEEDS[(SPEEDS.indexOf(now.speed) + 1) % SPEEDS.length] }),
  };
}

export type Player = ReturnType<typeof createPlayer>;

export function usePlaying<T>(player: Player, select: (now: Playing) => T): T {
  return useSyncExternalStore(player.subscribe, () => select(player.now()));
}

const WHEEL = 1 / 90;

export function useWheel(player: Player, box: RefObject<HTMLElement | null>, onMove: () => void): void {
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const turn = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const scroller = (event.target as Element).closest?.(".activity-scroll");
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 4) return;
      event.preventDefault();
      onMove();
      const by = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      player.seek(player.now().play + clamp(by * (event.deltaMode === 0 ? 1 : 30), -120, 120) * WHEEL);
    };
    element.addEventListener("wheel", turn, { passive: false });
    return () => element.removeEventListener("wheel", turn);
  }, [player, box, onMove]);
}
