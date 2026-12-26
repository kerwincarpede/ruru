import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { exactClock } from "../../app/times";
import { IconButton } from "../../ui/Button";
import Icon from "../../ui/Icon";
import { useKeys } from "../keys";
import { usePlaying, type Player } from "./player";
import { shortDate } from "./reading";
import type { TimeMap } from "./time";

export interface TimeAt {
  at: number;
  now: boolean;
}

interface BarProps {
  player: Player;
  timeAt: (play: number) => TimeAt;
  map: TimeMap;
  still: boolean;
  marks: ReactNode;
  onMove: () => void;
}

const LEAP = 0.1;

function Clock({ player, timeAt }: Pick<BarProps, "player" | "timeAt">) {
  const time = usePlaying(player, ({ play }) => exactClock(timeAt(play).at));
  const about = usePlaying(player, ({ play }) => {
    const { at, now } = timeAt(play);
    return now ? "Now" : shortDate(at);
  });
  return (
    <div className="activity-clock number">
      {time}
      <small>{about}</small>
    </div>
  );
}

function Track({ player, timeAt, map, marks, onMove }: Omit<BarProps, "still">) {
  const track = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const said = usePlaying(player, ({ play }) => {
    const { at } = timeAt(play);
    return `${shortDate(at)} ${exactClock(at)}`;
  });
  const value = usePlaying(player, ({ play }) => Math.round(play));
  useEffect(() => {
    let width = track.current?.clientWidth ?? 0;
    const draw = () => {
      const { play, total } = player.now();
      const part = play / total;
      if (fill.current) fill.current.style.transform = `scaleX(${part.toFixed(5)})`;
      if (head.current) head.current.style.transform = `translateX(${(part * width).toFixed(1)}px)`;
    };
    const stop = player.subscribe(draw);
    draw();
    if (typeof ResizeObserver === "undefined" || !track.current) return stop;
    const observer = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      draw();
    });
    observer.observe(track.current);
    return () => {
      stop();
      observer.disconnect();
    };
  }, [player]);

  const go = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width > 0) player.seek(((event.clientX - left) / width) * map.total);
  };
  const held = useRef<number | null>(null);
  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (held.current === event.pointerId) held.current = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const { play } = player.now();
    const to = { PageUp: play + map.total * LEAP, PageDown: play - map.total * LEAP }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    onMove();
    player.seek(to);
  };
  return (
    <div
      ref={track}
      className="activity-track"
      role="slider"
      tabIndex={0}
      aria-label="Time"
      aria-valuemin={0}
      aria-valuemax={Math.round(map.total)}
      aria-valuenow={value}
      aria-valuetext={said}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        held.current = event.pointerId;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        onMove();
        go(event);
      }}
      onPointerMove={(event) => held.current === event.pointerId && go(event)}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      <div ref={fill} className="activity-track-fill" />
      {marks}
      <div ref={head} className="activity-track-head" />
    </div>
  );
}

function Speed({ player }: { player: Player }) {
  const speed = usePlaying(player, (now) => now.speed);
  return (
    <button type="button" className="activity-speed number" aria-label={`Speed ${speed}×`} title="Speed" onClick={player.faster}>
      {speed === 0.5 ? "½" : speed}×
    </button>
  );
}

export default function Bar({ player, still, onMove, ...rest }: BarProps) {
  const playing = usePlaying(player, (now) => now.playing);
  const step = (by: 1 | -1) => {
    onMove();
    player.step(by);
  };
  const seek = (play: number) => {
    onMove();
    player.seek(play);
  };
  const toggle = () => {
    if (still) return;
    onMove();
    player.toggle();
  };
  useKeys({ ArrowLeft: () => step(-1), ArrowRight: () => step(1), Home: () => seek(0), End: () => seek(rest.map.total), " ": toggle, s: () => !still && player.faster() }, { over: true });
  return (
    <footer className="activity-bar">
      <IconButton icon="skip-back" label="Step back" kind="flat" onClick={() => step(-1)} />
      {!still && (
        <button type="button" className="activity-play" data-autofocus aria-label={playing ? "Pause" : "Play"} onClick={toggle}>
          <Icon name={playing ? "pause" : "play"} solid />
        </button>
      )}
      <IconButton icon="skip-forward" label="Step forward" kind="flat" autoFocusHere={still} onClick={() => step(1)} />
      <Clock player={player} timeAt={rest.timeAt} />
      <Track player={player} onMove={onMove} {...rest} />
      {!still && <Speed player={player} />}
    </footer>
  );
}
