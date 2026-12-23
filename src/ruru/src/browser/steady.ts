import { useLayoutEffect, useRef, type RefObject } from "react";
import { scroller } from "./scroller";

const PARTS = ".claim, .step, .doubts li, .trust, h2";
const STILL = 8;

export function useSteady(content: unknown, on: boolean): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const kept = useRef<{ part: Element; top: number } | null>(null);
  const own = useRef(false);
  useLayoutEffect(() => {
    const view = box.current;
    if (!on || !view) return;
    const page = scroller();
    const last = kept.current;
    if (last?.part.isConnected) {
      const moved = last.part.getBoundingClientRect().top - last.top;
      if (page.scrollTop > STILL && Math.abs(moved) > 0.5) {
        own.current = true;
        page.scrollBy({ top: moved, behavior: "instant" });
      }
      last.top = last.part.getBoundingClientRect().top;
    }
    const keep = () => {
      if (own.current) {
        own.current = false;
        return;
      }
      const from = document.querySelector(".incident-stage:not(.is-aside)")?.getBoundingClientRect().bottom ?? 0;
      const until = document.querySelector(".incident-answer")?.getBoundingClientRect().top ?? window.innerHeight;
      const read = page.scrollTop / Math.max(1, page.scrollHeight - page.clientHeight);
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
