import { useEffect, useState, type RefObject } from "react";
import { RECENT_DROPS_MS, frameRate, recentDrops, type FrameSample } from "./diagnostics";
import type { Go2rtcPlayer, PlayerState } from "./player";

interface Props {
  player: RefObject<Pick<Go2rtcPlayer, "connection" | "frames"> | null>;
  video: RefObject<HTMLVideoElement | null>;
  stream: string;
  state: PlayerState;
}

interface Sample {
  transport: string;
  rate?: ReturnType<typeof frameRate>;
  resolution?: string;
  behind?: { now: number; target?: number };
  dropped?: { recent?: number; total: number; frames: number };
}

const count = new Intl.NumberFormat("en-GB");
const share = (part: number, whole: number) => {
  const percent = whole ? (part / whole) * 100 : 0;
  return `${percent > 0 && percent < 0.1 ? "<0.1" : percent.toFixed(percent < 10 ? 1 : 0)}%`;
};

export default function TileDiagnostics({ player, video, stream, state }: Props) {
  const [sample, setSample] = useState<Sample>();
  useEffect(() => {
    let history: FrameSample[] = [];
    let generation: number | undefined;
    let active = true;
    const update = async () => {
      const element = video.current;
      const source = player.current;
      if (!element || !source) return;
      const counts = await source.frames();
      if (!active) return;
      const link = source.connection();
      const frames = counts && { ...counts, at: performance.now() };
      if (generation !== link.generation || !link.transport) history = [];
      const rate = link.transport ? frameRate(history[history.length - 1], frames) : undefined;
      const recent = frames && recentDrops(history, frames);
      if (frames) history = [...history.filter((past) => frames.at - past.at <= 2 * RECENT_DROPS_MS), frames];
      generation = link.generation;
      const ranges = element.buffered;
      setSample({
        transport: link.transport ? `${link.transport}${link.fallback ? " fallback" : ""} · ${link.status}` : "Offline",
        rate,
        resolution: element.videoWidth ? `${element.videoWidth}×${element.videoHeight}` : undefined,
        behind: link.transport === "MSE" && ranges.length ? { now: Math.max(0, ranges.end(ranges.length - 1) - element.currentTime), target: link.target } : undefined,
        dropped: counts && link.transport ? { recent, total: counts.dropped, frames: counts.shown + counts.dropped } : undefined,
      });
    };
    const first = setTimeout(() => void update(), 0);
    const timer = setInterval(() => void update(), 1000);
    return () => {
      active = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [player, video]);
  const behind = sample?.behind;
  const dropped = sample?.dropped;
  return (
    <aside className="tile-debug" aria-label="Stream info">
      <strong>{sample?.rate ? sample.rate.fps.toFixed(1) : "—"} fps</strong> · {state}
      <div>{sample?.transport ?? "Connecting…"}</div>
      <div className="debug-stream" title={stream}>{stream}{sample?.resolution && ` · ${sample.resolution}`}</div>
      {behind && <div>{behind.now.toFixed(1)} s behind{behind.target !== undefined && ` · aiming for ${behind.target.toFixed(1)} s`}</div>}
      {dropped && (
        <div>
          Dropped {dropped.recent === undefined ? "—" : count.format(dropped.recent)} in 10 s · {count.format(dropped.total)} since connecting ({share(dropped.total, dropped.frames)})
        </div>
      )}
    </aside>
  );
}
