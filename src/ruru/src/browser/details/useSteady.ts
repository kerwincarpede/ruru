import { useLayoutEffect, useRef, type RefObject } from "react";

const PARTS = "p, li, h3, button";
const STILL = 8;

export function useSteady(content: unknown, on: boolean): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const kept = useRef<{ part: Element; top: number } | null>(null);
  const own = useRef(false);
  useLayoutEffect(() => {
    const view = box.current;
    if (!on || !view) return;
    const last = kept.current;
    if (last?.part.isConnected) {
      const moved = last.part.getBoundingClientRect().top - last.top;
      if (view.scrollTop > STILL && Math.abs(moved) > 0.5) {
        const before = view.scrollTop;
        view.scrollTop = before + moved;
        own.current = view.scrollTop !== before;
      }
      last.top = last.part.getBoundingClientRect().top;
    }
    const keep = () => {
      if (own.current) {
        own.current = false;
        return;
      }
      const { top, height } = view.getBoundingClientRect();
      const read = view.scrollTop / Math.max(1, view.scrollHeight - view.clientHeight);
      const line = top + height * read;
      const parts = [...view.querySelectorAll(PARTS)];
      const part = parts.findLast((item) => item.getBoundingClientRect().top <= line) ?? parts[0];
      kept.current = part ? { part, top: part.getBoundingClientRect().top } : null;
    };
    if (!last?.part.isConnected) keep();
    view.addEventListener("scroll", keep, { passive: true });
    window.addEventListener("resize", keep);
    return () => {
      view.removeEventListener("scroll", keep);
      window.removeEventListener("resize", keep);
    };
  }, [content, on]);
  return box;
}
