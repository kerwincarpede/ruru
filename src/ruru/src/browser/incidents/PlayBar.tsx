import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { lasting } from "../../app/times";
import { IconButton } from "../../ui/Button";
import type { Mark } from "./footage";
import { quietAt, type Stretch } from "./quiet";
import { between } from "./timeline";

const SPEEDS = [1, 2, 4];

interface PlayBarProps {
  what: "clip" | "clips" | "footage";
  playing: boolean;
  now: number;
  length: number;
  at: string;
  speed: number;
  onToggle: () => void;
  onSeek: (to: number) => void;
  onSpeed: (speed: number) => void;
  marks?: Mark[];
  skipped?: Stretch[];
  children?: ReactNode;
}

export default function PlayBar({ what, playing, now, length, at, speed, onToggle, onSeek, onSpeed, marks = [], skipped = [], children }: PlayBarProps) {
  const track = useRef<HTMLDivElement>(null);
  const seekTo = ({ clientX }: { clientX: number }) => {
    const box = track.current?.getBoundingClientRect();
    if (box?.width) onSeek(((clientX - box.left) / box.width) * length);
  };
  const grab = (down: ReactPointerEvent<HTMLDivElement>) => {
    if (down.button !== 0) return;
    down.currentTarget.setPointerCapture?.(down.pointerId);
    seekTo(down);
  };
  const place = (time: number) => (length ? between(time / length, 0, 1) : 0);
  const part = place(now);
  const said = `${at}, ${lasting(now)} of ${lasting(length)}`;
  return (
    <div className="playbar">
      <IconButton icon={playing ? "pause" : "play"} label={`${playing ? "Pause" : "Resume"} the ${what}`} kind="flat" className="playbar-play" onClick={onToggle} />
      <div
        ref={track}
        className="playbar-track"
        role="slider"
        tabIndex={0}
        aria-label={`Time in the ${what}`}
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(now)}
        aria-valuetext={quietAt(skipped, now) ? `${said}, a quiet part` : said}
        onPointerDown={grab}
        onPointerMove={(move) => move.currentTarget.hasPointerCapture?.(move.pointerId) && seekTo(move)}
      >
        <i style={{ transform: `scaleX(${part})` }} />
        {skipped.map(({ from, to }) => (
          <s key={from} style={{ left: `${place(from) * 100}%`, width: `${(place(to) - place(from)) * 100}%` }} />
        ))}
        {marks.map(({ at: spot, kind }) => (
          <b key={`${kind} ${spot}`} className={`is-${kind}`} style={{ left: `${spot * 100}%` }} />
        ))}
        <u style={{ left: `${part * 100}%` }} />
      </div>
      <span className="playbar-time">{at}</span>
      <button type="button" className="playbar-speed" aria-label={`Speed ${speed}×`} title="Speed" onClick={() => onSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}>
        {speed}×
      </button>
      {children}
    </div>
  );
}
