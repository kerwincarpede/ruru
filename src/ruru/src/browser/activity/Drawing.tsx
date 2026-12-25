import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createBrush, type Brush } from "./draw";
import type { Player } from "./player";
import { boxed, type Box, type Rows } from "./room";
import type { Scene } from "./scene";
import { clamp } from "./time";

const HANDS_OFF = 2500;
const RAIL = 6;

interface DrawingProps {
  player: Player;
  scene: Scene;
  still: boolean;
  chosen: ReadonlySet<number> | null;
  children: ReactNode;
}

export default function Drawing({ player, scene, still, chosen, children }: DrawingProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const movers = useRef<HTMLDivElement>(null);
  const brush = useRef<Brush | null>(null);
  const picked = useRef(chosen);

  useLayoutEffect(() => {
    if (!canvas.current || !movers.current) return;
    brush.current = createBrush(canvas.current, movers.current, still);
    return () => void (brush.current = null);
  }, [still]);

  useLayoutEffect(() => {
    picked.current = chosen;
    const draw = () => brush.current?.draw({ play: player.now().play, wall: performance.now(), chosen: picked.current });
    brush.current?.show(scene);
    draw();
    return player.subscribe(draw);
  }, [player, scene, still, chosen]);

  return (
    <div className="activity-drawing" style={{ height: scene.height }}>
      <canvas ref={canvas} aria-hidden="true" />
      <div ref={movers} className="activity-movers" aria-hidden="true" />
      {children}
    </div>
  );
}

interface ScrollerProps {
  player: Player;
  view: Box;
  rows: Rows;
  rowAt: (play: number) => number[];
  still: boolean;
  label: string;
  onScrolled?: (top: number) => void;
  children: ReactNode;
}

function useFollow(scroller: RefObject<HTMLDivElement | null>, { player, rows, rowAt, still }: Pick<ScrollerProps, "player" | "rows" | "rowAt" | "still">): void {
  useEffect(() => {
    const view = scroller.current;
    const { height, count, seen } = rows;
    if (!view || seen >= count) return;
    let touched = -HANDS_OFF;
    let first = Math.round(view.scrollTop / height);
    const hold = () => void (touched = performance.now());
    const follow = () => {
      if (performance.now() - touched < HANDS_OFF) return;
      const [main, ...others] = rowAt(player.now().play);
      if (main === undefined) return;
      let [low, high] = [main, main];
      for (const row of others) if (Math.max(high, row) - Math.min(low, row) < seen) [low, high] = [Math.min(low, row), Math.max(high, row)];
      if (touched > 0) first = Math.round(view.scrollTop / height);
      touched = -HANDS_OFF;
      if (low >= first && high < first + seen) return;
      first = clamp(low < first ? low : Math.min(low, high - seen + 1 + Number(seen > 2)), 0, count - seen);
      view.scrollTo?.({ top: Math.round(first * height), behavior: still ? "auto" : "smooth" });
    };
    view.addEventListener("touchmove", hold, { passive: true });
    view.addEventListener("wheel", hold, { passive: true });
    const stop = player.subscribe(follow);
    follow();
    return () => {
      stop();
      view.removeEventListener("touchmove", hold);
      view.removeEventListener("wheel", hold);
    };
  }, [scroller, player, rows, rowAt, still]);
}

export function Scroller({ player, view, rows, rowAt, still, label, onScrolled, children }: ScrollerProps) {
  const scroller = useRef<HTMLDivElement>(null);
  useFollow(scroller, { player, rows, rowAt, still });
  const thumb = useRef<HTMLElement>(null);
  const scrolled = useRef(onScrolled);
  useEffect(() => {
    scrolled.current = onScrolled;
  });
  const scrolls = rows.seen < rows.count;
  const track = view.h - RAIL * 2;
  const point = (top: number) => {
    if (thumb.current) thumb.current.style.transform = `translateY(${((top / (rows.count * rows.height)) * track).toFixed(1)}px)`;
  };
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (!scrolls) {
      if (element.scrollTop !== 0) element.scrollTop = 0;
      scrolled.current?.(0);
    } else if (thumb.current) {
      thumb.current.style.transform = `translateY(${((element.scrollTop / (rows.count * rows.height)) * track).toFixed(1)}px)`;
    }
  }, [scrolls, rows.count, rows.height, track]);
  return (
    <>
      <div
        ref={scroller}
        className={scrolls ? "activity-scroll has-rows" : "activity-scroll"}
        role="group"
        aria-label={label}
        style={{ ...boxed(view), scrollSnapType: scrolls ? "y mandatory" : undefined }}
        onScroll={({ currentTarget }) => {
          point(currentTarget.scrollTop);
          onScrolled?.(currentTarget.scrollTop);
        }}
      >
        {children}
        {scrolls && Array.from({ length: rows.count }, (_, index) => <i key={index} className="activity-snap" style={{ top: index * rows.height, height: rows.height }} />)}
      </div>
      {scrolls && <i ref={thumb} className="activity-thumb" style={{ left: view.x + view.w - RAIL / 2, top: view.y + RAIL, height: (track * rows.seen) / rows.count }} />}
    </>
  );
}
