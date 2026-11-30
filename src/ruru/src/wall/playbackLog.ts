import { reportPlayback, type StreamPlayback } from "../app/api";

/**
 * Playback counters for each MSE stream, sent to Ruru's journal once a
 * minute while any player runs. Numbers only: no camera names, and nothing
 * leaves the computer.
 */

/** How often the counters are sent. */
export const REPORT_MS = 60 * 1000;

/** One stream's counters, for the player to fill in. */
export interface PlaybackCounter {
  connected(): void;
  /** Playback fell too close to the newest frame and waited to get back to its target. */
  paused(): void;
  skipped(): void;
  arrived(): void;
  presented(frames: number): void;
  /** Frames whose turn came without the screen showing them. */
  dropped(frames: number): void;
  /** How far behind the newest frame playback is and means to be, and the stream's frame interval when known. */
  lag(seconds: number, target: number, frameInterval?: number): void;
  /** The player stopped: its counters go in the next report, then it is forgotten. */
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

/** Starts counting one player's stream. */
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

/** Sends each stream’s counters since the last report, then starts the counts again. */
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
  // The journal line is housekeeping; a failure must not disturb playback.
  void reportPlayback(report).catch(() => {});
}

function stopTimer(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Forgets every counter and stops the timer. For tests. */
export function forgetPlayback(): void {
  streams.clear();
  stopTimer();
}
