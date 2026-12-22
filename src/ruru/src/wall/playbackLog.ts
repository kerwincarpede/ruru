import { reportPlayback, type StreamPlayback } from "../app/api";

export const REPORT_MS = 60 * 1000;

export interface PlaybackCounter {
  connected(): void;
  paused(): void;
  skipped(): void;
  arrived(): void;
  presented(frames: number): void;
  dropped(frames: number): void;
  lag(seconds: number, target: number, frameInterval?: number): void;
  close(): void;
}

interface Counts extends StreamPlayback {
  players: number;
}

const empty = (): Counts => ({
  connections: 0,
  pauses: 0,
  skips: 0,
  arrived: 0,
  presented: 0,
  dropped: 0,
  lagS: 0,
  lagFrames: 0,
  targetS: 0,
  players: 0,
});

const streams = new Map<string, Counts>();
let timer: ReturnType<typeof setInterval> | null = null;

export function openPlaybackCounter(key: string): PlaybackCounter {
  const counts = streams.get(key) ?? empty();
  streams.set(key, counts);
  counts.players++;
  timer ??= setInterval(sendPlayback, REPORT_MS);
  return {
    connected: () => void counts.connections++,
    paused: () => void counts.pauses++,
    skipped: () => void counts.skips++,
    arrived: () => void counts.arrived++,
    presented: (frames) => {
      if (frames > 0) counts.presented += frames;
    },
    dropped: (frames) => {
      if (frames > 0) counts.dropped += frames;
    },
    lag: (seconds, target, frameInterval) => {
      counts.lagS = round(Math.max(0, seconds));
      counts.lagFrames = frameInterval ? round(Math.max(0, seconds) / frameInterval) : 0;
      counts.targetS = round(Math.max(0, target));
    },
    close: () => {
      counts.players--;
    },
  };
}

const round = (value: number) => Math.round(value * 100) / 100;

function sendPlayback(): void {
  if (streams.size === 0) return;
  const report: StreamPlayback[] = [];
  for (const [key, counts] of streams) {
    const { players, ...numbers } = counts;
    report.push(numbers);
    if (players === 0) streams.delete(key);
    else Object.assign(counts, { ...empty(), players, lagS: counts.lagS, lagFrames: counts.lagFrames, targetS: counts.targetS });
  }
  if (streams.size === 0) stopTimer();
  void reportPlayback(report).catch(() => {});
}

function stopTimer(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export function forgetPlayback(): void {
  streams.clear();
  stopTimer();
}
