import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { CLOSER, kept, turned, WHOLE, zoomed, type Size, type View } from "./zoom";

const TWICE_MS = 320;
const NEAR = 30;
const STILL = 8;
const NUDGE = 80;

interface Point {
  x: number;
  y: number;
}

interface Hand {
  points: Map<number, Point>;
  from: Point & { at: number };
  moved: boolean;
  pinched: boolean;
  tapped: (Point & { at: number }) | null;
}

interface Hands {
  area: RefObject<HTMLDivElement | null>;
  token: string;
  first: boolean;
  last: boolean;
  onTurn: (by: -1 | 1) => void;
}

export function useHands({ area, token, first, last, onTurn }: Hands) {
  const [seen, setSeen] = useState<{ token: string; view: View }>({ token, view: WHOLE });
  const now = useRef(seen);
  if (seen.token !== token) setSeen({ token, view: WHOLE });
  useEffect(() => {
    if (now.current.token !== token) now.current = { token, view: WHOLE };
  }, [token]);
  const [swiped, setSwiped] = useState(0);
  const [held, setHeld] = useState(false);
  const hand = useRef<Hand>({ points: new Map(), from: { x: 0, y: 0, at: 0 }, moved: false, pinched: false, tapped: null });
  const view = seen.token === token ? seen.view : WHOLE;
  const close = view.scale > 1;

  const sizes = (): [Size, Size] => {
    const box = area.current?.getBoundingClientRect() ?? { width: 0, height: 0 };
    const image = area.current?.querySelector<HTMLImageElement>("[data-current]");
    return [
      { width: box.width, height: box.height },
      { width: image?.naturalWidth ?? 0, height: image?.naturalHeight ?? 0 },
    ];
  };
  const middleOf = ({ x, y }: Point): Point => {
    const box = area.current?.getBoundingClientRect();
    return box ? { x: x - box.x - box.width / 2, y: y - box.y - box.height / 2 } : { x: 0, y: 0 };
  };
  const looking = () => (now.current.token === token ? now.current.view : WHOLE);
  const look = (next: View) => {
    now.current = { token, view: next };
    setSeen(now.current);
  };
  const zoomBy = (by: number, at: Point = { x: 0, y: 0 }) => look(zoomed(looking(), by, at, ...sizes()));
  const pan = (x: number, y: number) => {
    const from = looking();
    look(kept({ ...from, x: from.x + x, y: from.y + y }, ...sizes()));
  };
  const toggle = (at?: Point) => (close ? look(WHOLE) : zoomBy(CLOSER, at));

  const latest = useRef<{ onKey: (event: KeyboardEvent) => void; onWheel: (event: WheelEvent) => void }>({ onKey: () => {}, onWheel: () => {} });
  useEffect(() => {
    latest.current = {
      onWheel: (event) => {
        event.preventDefault();
        if (event.deltaY === 0) return;
        zoomBy(event.deltaY < 0 ? 1.2 : 1 / 1.2, middleOf({ x: event.clientX, y: event.clientY }));
      },
      onKey: (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const ways: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
        const way = ways[event.key];
        if (way && close) pan(way[0] * NUDGE, way[1] * NUDGE);
        else if (way?.[0]) onTurn(way[0] < 0 ? 1 : -1);
        else if (event.key === "+" || event.key === "=") zoomBy(1.5);
        else if (event.key === "-") zoomBy(1 / 1.5);
        else if (event.key === "0") look(WHOLE);
        else return;
        event.preventDefault();
        event.stopPropagation();
      },
    };
  });
  useEffect(() => {
    const element = area.current;
    const onKey = (event: KeyboardEvent) => latest.current.onKey(event);
    const onWheel = (event: WheelEvent) => latest.current.onWheel(event);
    window.addEventListener("keydown", onKey, true);
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      element?.removeEventListener("wheel", onWheel);
    };
  }, [area]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const { points } = hand.current;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.size === 1) Object.assign(hand.current, { from: { x: event.clientX, y: event.clientY, at: event.timeStamp }, moved: false, pinched: false });
    else {
      hand.current.pinched = true;
      setSwiped(0);
    }
    setHeld(true);
  };
  const onPointerMove = (event: PointerEvent) => {
    const { points, from, pinched } = hand.current;
    const before = points.get(event.pointerId);
    if (!before) return;
    const after = { x: event.clientX, y: event.clientY };
    const other = [...points].find(([id]) => id !== event.pointerId)?.[1];
    points.set(event.pointerId, after);
    if (Math.hypot(after.x - from.x, after.y - from.y) > STILL) hand.current.moved = true;
    if (other) {
      const apart = (point: Point) => Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
      const middle = (point: Point) => middleOf({ x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 });
      const [old, next] = [middle(before), middle(after)];
      const closer = zoomed(looking(), apart(after) / apart(before), old, ...sizes());
      look(kept({ ...closer, x: closer.x + next.x - old.x, y: closer.y + next.y - old.y }, ...sizes()));
    } else if (looking().scale > 1) pan(after.x - before.x, after.y - before.y);
    else if (!pinched && hand.current.moved) setSwiped((after.x - from.x) * ((after.x < from.x ? last : first) ? 0.25 : 1));
  };
  const onPointerUp = (event: PointerEvent) => {
    const { points, from, moved, pinched, tapped } = hand.current;
    if (!points.delete(event.pointerId) || points.size > 0) return;
    setHeld(false);
    setSwiped(0);
    if (event.type === "pointercancel" || event.type === "lostpointercapture") return;
    const at = { x: event.clientX, y: event.clientY };
    if (!moved && !pinched) {
      const again = tapped && event.timeStamp - tapped.at < TWICE_MS && Math.hypot(at.x - tapped.x, at.y - tapped.y) < NEAR;
      if (again) toggle(middleOf(at));
      hand.current.tapped = again ? null : { ...at, at: event.timeStamp };
      return;
    }
    if (close || pinched) return;
    const by = turned(at.x - from.x, event.timeStamp - from.at, area.current?.clientWidth ?? 0);
    if (by !== 0) onTurn(by);
  };
  return { view, swiped, held, close, toggle: () => toggle(), handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onLostPointerCapture: onPointerUp } };
}
