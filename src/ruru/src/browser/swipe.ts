import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

const EDGE = 24;
const START = 12;
export const FAR = 110;

export function useSwipe(on: boolean, onSwiped: () => void) {
  const from = useRef<{ pointer: number; x: number; y: number; moved: boolean } | null>(null);
  const swiped = useRef(false);
  const [by, setBy] = useState(0);
  if (!on && by !== 0) setBy(0);
  const end = () => {
    from.current = null;
    setBy(0);
  };
  const onClickCapture = (event: MouseEvent) => {
    if (!swiped.current) return;
    swiped.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const forget = () => {
    swiped.current = false;
  };
  useEffect(() => {
    if (!on) from.current = null;
  }, [on]);
  if (!on) return { by: 0, swipe: { onPointerDown: forget, onClickCapture } };
  const release = (event: PointerEvent) => {
    if (from.current?.pointer === event.pointerId) end();
  };
  return {
    by,
    swipe: {
      onPointerDown: (event: PointerEvent) => {
        forget();
        if (event.pointerType === "touch" && event.isPrimary && event.clientX > EDGE) from.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      },
      onPointerMove: (event: PointerEvent) => {
        const start = from.current;
        if (!start || start.pointer !== event.pointerId) return;
        const x = event.clientX - start.x;
        if (!start.moved && Math.abs(event.clientY - start.y) > START) return end();
        if (!start.moved && x > START) {
          start.moved = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        if (start.moved) setBy(Math.max(0, Math.min(x, FAR * 1.3)));
      },
      onPointerUp: (event: PointerEvent) => {
        const start = from.current;
        if (!start || start.pointer !== event.pointerId) return;
        swiped.current = start.moved;
        const done = start.moved && event.clientX - start.x >= FAR;
        end();
        if (done) onSwiped();
      },
      onPointerCancel: release,
      onLostPointerCapture: (event: PointerEvent) => {
        if (event.target === event.currentTarget) release(event);
      },
      onClickCapture,
    },
  };
}
