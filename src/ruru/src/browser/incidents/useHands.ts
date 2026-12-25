import { useEffect, useRef, type RefObject } from "react";
import type { PlaceActions } from "./place";
import { CLOSER, WHOLE, zoomed, kept, type Size, type Spot, type View } from "./zoom";

const EDGE = 22;
const WHEEL_STEP = 50;
const WHEEL_REST = 220;
const TAP_MS = 280;
const TAP_NEAR = 24;
const STILL = 8;
const STEP = 60;
const STEP_PHONE = 44;

interface Hands {
  actions: Pick<PlaceActions, "walk" | "pause">;
  picture: () => Size;
}

const middle = (spots: Spot[]): Spot => ({ x: spots.reduce((sum, { x }) => sum + x, 0) / spots.length, y: spots.reduce((sum, { y }) => sum + y, 0) / spots.length });
const apart = ([a, b]: Spot[]) => Math.hypot(a.x - b.x, a.y - b.y) || 1;

export interface Zoom {
  by: (part: number) => void;
  whole: () => void;
}

export function useHands(box: RefObject<HTMLElement | null>, moved: RefObject<HTMLElement | null>, { actions, picture }: Hands): RefObject<Zoom> {
  const zoom = useRef<Zoom>({ by: () => {}, whole: () => {} });
  useEffect(() => {
    const root = box.current;
    const inside = moved.current;
    if (!root || !inside) return;
    const listening = new AbortController();
    const { signal } = listening;
    const down = new Map<number, Spot>();
    let view: View = WHOLE;
    let from = 0;
    let turning = false;
    let start: Spot | null = null;
    let tap: (Spot & { time: number }) | null = null;
    let wheel = 0;
    let wheeled = 0;
    let byTouch = false;

    const size = (): Size => ({ width: root.clientWidth, height: root.clientHeight });
    const spot = ({ clientX, clientY }: { clientX: number; clientY: number }): Spot => {
      const { left, top, width, height } = root.getBoundingClientRect();
      return { x: clientX - left - width / 2, y: clientY - top - height / 2 };
    };
    const put = (next: View, soft = false) => {
      view = next;
      root.toggleAttribute("data-zoomed", view.scale > 1);
      inside.classList.toggle("is-soft", soft);
      inside.style.transform = view.scale > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})` : "";
    };
    const closer = (by: number, at: Spot, soft = false) => put(zoomed(view, by, at, size(), picture()), soft);
    zoom.current = { by: (part) => closer(part, { x: 0, y: 0 }, true), whole: () => put(WHOLE) };

    const twice = (at: Spot) => (view.scale > 1 ? put(WHOLE, true) : closer(CLOSER, at, true));

    root.addEventListener(
      "pointerdown",
      (event) => {
        byTouch = event.pointerType === "touch";
        if (event.button !== 0 || (event.pointerType === "touch" && event.clientX < EDGE)) return;
        if (event.target instanceof Element && event.target.closest("button, select, .clip, .clipwall")) return;
        root.setPointerCapture?.(event.pointerId);
        const at = spot(event);
        down.set(event.pointerId, at);
        start = down.size === 1 && byTouch ? at : null;
        if (!start) tap = null;
        turning = down.size === 1 && view.scale === 1;
        from = event.clientX;
        actions.pause();
      },
      { signal },
    );
    root.addEventListener(
      "pointermove",
      (event) => {
        const was = down.get(event.pointerId);
        if (!was) return;
        const before = [...down.values()];
        const at = spot(event);
        if (start && Math.hypot(at.x - start.x, at.y - start.y) > STILL) start = null;
        down.set(event.pointerId, at);
        const now = [...down.values()];
        if (now.length > 1) {
          tap = null;
          const [old, next] = [middle(before), middle(now)];
          const spread = apart(now) / apart(before);
          const moving = { ...view, x: view.x + next.x - old.x, y: view.y + next.y - old.y };
          return put(zoomed(moving, spread, next, size(), picture()));
        }
        if (!turning) {
          if (view.scale > 1) put(kept({ ...view, x: view.x + at.x - was.x, y: view.y + at.y - was.y }, size(), picture()));
          return;
        }
        const step = document.documentElement.dataset.layout === "phone" ? STEP_PHONE : STEP;
        while (Math.abs(event.clientX - from) >= step) {
          const way = event.clientX > from ? -1 : 1;
          from -= way * step;
          tap = null;
          actions.walk(way);
        }
      },
      { signal },
    );
    const lift = (event: PointerEvent, done: boolean) => {
      const was = down.get(event.pointerId);
      if (!was) return;
      down.delete(event.pointerId);
      if (down.size > 0) {
        turning = false;
        return;
      }
      if (!done || !start) {
        tap = null;
        return;
      }
      const again = tap && event.timeStamp - tap.time < TAP_MS && Math.hypot(was.x - tap.x, was.y - tap.y) < TAP_NEAR;
      tap = again ? null : { ...was, time: event.timeStamp };
      if (again) twice(was);
    };
    root.addEventListener("pointerup", (event) => lift(event, true), { signal });
    root.addEventListener("pointercancel", (event) => lift(event, false), { signal });
    root.addEventListener("lostpointercapture", (event) => lift(event, false), { signal });
    root.addEventListener("dblclick", (event) => !byTouch && event.target instanceof Element && !event.target.closest("button, select, .clip, .clipwall") && twice(spot(event)), { signal });
    root.addEventListener(
      "wheel",
      (event) => {
        if (event.target instanceof Element && event.target.closest(".clip, .clipwall")) return;
        event.preventDefault();
        if (event.ctrlKey || view.scale > 1) return closer(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.003)), spot(event));
        actions.pause();
        if (event.timeStamp - wheeled > WHEEL_REST) wheel = 0;
        wheeled = event.timeStamp;
        const unit = event.deltaMode === 1 ? 16 : 1;
        wheel += (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * unit;
        while (Math.abs(wheel) >= WHEEL_STEP) {
          const way = wheel > 0 ? 1 : -1;
          wheel -= way * WHEEL_STEP;
          actions.walk(way);
        }
      },
      { signal, passive: false },
    );
    for (const name of ["gesturestart", "gesturechange"]) root.addEventListener(name, (event) => event.preventDefault(), { signal });
    return () => {
      listening.abort();
      put(WHOLE);
    };
  }, [box, moved, actions, picture]);
  return zoom;
}
