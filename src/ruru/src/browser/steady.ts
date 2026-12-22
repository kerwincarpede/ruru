import { useLayoutEffect, useRef, type RefObject } from "react";

const PARTS = ".claim, .step, .doubts li, .trust, h2";
const STILL = 8;

export function useSteady(content: unknown, on: boolean): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const kept = useRef<{ part: Element; top: number } | null>(null);
  const own = useRef(false);
  useLayoutEffect(() => {
    const view = box.current;
    if (!on || !view) return;
    const inside = getComputedStyle(view).overflowY === "auto";
    const scroller = inside ? view : document.documentElement;
    const last = kept.current;
    if (last?.part.isConnected) {
      const moved = last.part.getBoundingClientRect().top - last.top;
      if (scroller.scrollTop > STILL && Math.abs(moved) > 0.5) {
        own.current = true;
        scroller.scrollBy({ top: moved, behavior: "instant" });
      }
      last.top = last.part.getBoundingClientRect().top;
    }
    const keep = () => {
      if (own.current) {
        own.current = false;
        return;
      }
      const from = inside ? view.getBoundingClientRect().top : (document.querySelector(".incident-stage")?.getBoundingClientRect().bottom ?? 0);
      const until = document.querySelector(".incident-answer")?.getBoundingClientRect().top ?? window.innerHeight;
      const read = scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      const line = from + (until - from) * read;
      const parts = [...view.querySelectorAll(PARTS)];
      const part = parts.findLast((item) => item.getBoundingClientRect().top <= line) ?? parts[0];
      kept.current = part ? { part, top: part.getBoundingClientRect().top } : null;
    };
    if (!last?.part.isConnected) keep();
    window.addEventListener("scroll", keep, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", keep, { capture: true });
  }, [content, on]);
  return box;
}
