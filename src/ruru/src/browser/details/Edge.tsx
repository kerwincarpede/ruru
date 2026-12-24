import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { fitWidth, keepWidth, keptWidth, LEAST, MOST } from "./kept";

const STEP = 24;
const LEAST_STAGE = 440;

interface Held {
  pointer: number;
  from: number;
  width: number;
  room: number;
  moved: boolean;
}

function measure(edge: HTMLElement): { width: number; room: number } {
  const scene = edge.closest<HTMLElement>(".scene");
  const width = edge.parentElement?.getBoundingClientRect().width ?? 0;
  const stage = scene?.querySelector(".scene-stage")?.getBoundingClientRect().width ?? 0;
  const least = scene ? parseFloat(getComputedStyle(scene).getPropertyValue("--stage-least")) : NaN;
  return { width, room: width + stage - (Number.isNaN(least) ? LEAST_STAGE : least) };
}

export default function Edge() {
  const edge = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(keptWidth);
  const [shown, setShown] = useState({ width: LEAST, room: MOST });
  const [held, setHeld] = useState<Held | null>(null);
  const dragging = held !== null;

  useLayoutEffect(() => {
    const scene = edge.current?.closest<HTMLElement>(".scene");
    if (!scene || width === null) return;
    scene.style.setProperty("--details-width", `${width}px`);
    return () => void scene.style.removeProperty("--details-width");
  }, [width]);

  useLayoutEffect(() => {
    const scene = edge.current?.closest<HTMLElement>(".scene");
    if (!scene || !dragging) return;
    scene.toggleAttribute("data-resizing", true);
    return () => void scene.toggleAttribute("data-resizing", false);
  }, [dragging]);

  const look = () => {
    if (edge.current) setShown(measure(edge.current));
  };

  const settle = (next: number | null) => {
    setWidth(next);
    keepWidth(next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || held) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setHeld({ pointer: event.pointerId, from: event.clientX, moved: false, ...measure(event.currentTarget) });
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (held?.pointer !== event.pointerId) return;
    const by = held.from - event.clientX;
    if (by === 0 && !held.moved) return;
    if (!held.moved) setHeld({ ...held, moved: true });
    setWidth(fitWidth(held.width + by, held.room));
  };

  const onEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (held?.pointer !== event.pointerId) return;
    setHeld(null);
    if (held.moved) keepWidth(width);
    look();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const now = measure(event.currentTarget);
    const wanted = { ArrowLeft: now.width + STEP, ArrowRight: now.width - STEP, Home: LEAST, End: now.room }[event.key];
    if (wanted === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const next = fitWidth(wanted, now.room);
    settle(next);
    setShown({ width: next, room: now.room });
  };

  return (
    <div
      ref={edge}
      className="details-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of details"
      aria-valuenow={Math.round(dragging && width !== null ? width : shown.width)}
      aria-valuemin={LEAST}
      aria-valuemax={fitWidth(MOST, shown.room)}
      title="Drag to resize. Double-click to reset."
      tabIndex={0}
      onFocus={look}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
      onDoubleClick={() => settle(null)}
      onKeyDown={onKeyDown}
    />
  );
}
