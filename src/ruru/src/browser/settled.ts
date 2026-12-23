import { useEffect, useState } from "react";
import { scroller } from "./scroller";

export const TOUCH_MS = 2500;
export const MOUSE_MS = 10_000;
const AIMED = ".item, .home-focus, .harmless";
const SCROLLED = 120;

export function useNear(): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const sense = (time: number) => {
      window.clearTimeout(timer);
      setNear(true);
      timer = window.setTimeout(() => setNear(false), time);
    };
    const aimed = (event: Event) => event.target instanceof Element && event.target.closest(AIMED) !== null;
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") sense(TOUCH_MS);
      else if (aimed(event)) sense(MOUSE_MS);
    };
    const onKey = (event: KeyboardEvent) => {
      if (aimed(event)) sense(MOUSE_MS);
    };
    const onScroll = () => sense(TOUCH_MS);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("pointermove", onPointer);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, []);
  return near;
}

export function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const look = () => setScrolled(scroller().scrollTop > SCROLLED);
    look();
    window.addEventListener("scroll", look, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", look, { capture: true });
  }, []);
  return scrolled;
}

interface Item {
  id: string;
}

export function useSteady<T extends Item>(items: T[], hold: boolean): { steady: T[]; news: T[]; settle: () => void } {
  const [order, setOrder] = useState(() => items.map(({ id }) => id));
  const ids = items.map(({ id }) => id);
  if ((!hold || order.length === 0) && ids.join(" ") !== order.join(" ")) setOrder(ids);
  const place = new Map(order.map((id, index) => [id, index]));
  const steady = items.filter(({ id }) => place.has(id)).sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0));
  return { steady: hold ? steady : items, news: hold ? items.filter(({ id }) => !place.has(id)) : [], settle: () => setOrder(ids) };
}
