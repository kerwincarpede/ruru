import { useRef, useState, type MouseEvent, type PointerEvent } from "react";

const EDGE = 24;
const START = 12;
export const FAR = 110;

export function useSwipe(on: boolean, onSwiped: () => void) {
  const from = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const swiped = useRef(false);
  const [by, setBy] = useState(0);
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
  if (!on) return { by: 0, swipe: { onPointerDown: forget, onClickCapture } };
  return {
    by,
    swipe: {
      onPointerDown: (event: PointerEvent) => {
        forget();
        if (event.pointerType === "touch" && event.isPrimary && event.clientX > EDGE) from.current = { x: event.clientX, y: event.clientY, moved: false };
      },
      onPointerMove: (event: PointerEvent) => {
        const start = from.current;
        if (!start) return;
        const x = event.clientX - start.x;
        if (!start.moved && Math.abs(event.clientY - start.y) > START) return end();
        if (x > START) start.moved = true;
        if (start.moved) setBy(Math.max(0, Math.min(x, FAR * 1.3)));
      },
      onPointerUp: (event: PointerEvent) => {
        const start = from.current;
        if (!start) return;
        swiped.current = start.moved;
        const done = start.moved && event.clientX - start.x >= FAR;
        end();
        if (done) onSwiped();
      },
      onPointerCancel: end,
      onClickCapture,
    },
  };
}
