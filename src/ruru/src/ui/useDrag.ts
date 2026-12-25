import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

const STARTS = 6;
const FAR = 120;
const FAST = 0.5;

interface Drag {
  way: "up" | "down" | "left" | "right";
  onDrag: (by: number | null) => void;
  onDone: () => void;
}

export interface HandleProps {
  onPointerDown: (event: ReactPointerEvent) => void;
}

export function useDrag({ way, onDrag, onDone }: Drag): HandleProps {
  const latest = useRef({ onDrag, onDone });
  const stop = useRef(() => {});
  useEffect(() => {
    latest.current = { onDrag, onDone };
  });
  useEffect(() => () => stop.current(), []);

  const onPointerDown = useCallback(
    (down: ReactPointerEvent) => {
      if (down.button !== 0) return;
      stop.current();
      const listening = new AbortController();
      const { signal } = listening;
      const along = ({ clientX, clientY }: { clientX: number; clientY: number }) => (way === "left" || way === "right" ? clientX : clientY);
      const from = along(down);
      const since = down.timeStamp;
      let by = 0;
      let on = false;
      const mine = (event: PointerEvent) => event.pointerId === down.pointerId;
      const end = (event: PointerEvent, done: boolean) => {
        if (!mine(event)) return;
        listening.abort();
        if (!on) return;
        const swallow = (click: Event) => {
          click.stopPropagation();
          click.preventDefault();
        };
        window.addEventListener("click", swallow, true);
        setTimeout(() => window.removeEventListener("click", swallow, true));
        const fast = by / Math.max(1, event.timeStamp - since) > FAST;
        latest.current.onDrag(null);
        if (done && (by > FAR || fast)) latest.current.onDone();
      };
      stop.current = () => {
        if (signal.aborted) return;
        listening.abort();
        if (on) latest.current.onDrag(null);
      };
      window.addEventListener(
        "pointermove",
        (event) => {
          if (!mine(event)) return;
          by = Math.max(0, (along(event) - from) * (way === "down" || way === "right" ? 1 : -1));
          on ||= by > STARTS;
          if (on) latest.current.onDrag(by);
        },
        { signal },
      );
      window.addEventListener("pointerup", (event) => end(event, true), { signal });
      window.addEventListener("pointercancel", (event) => end(event, false), { signal });
      window.addEventListener("dragstart", (event) => event.preventDefault(), { signal });
    },
    [way],
  );
  return { onPointerDown };
}
