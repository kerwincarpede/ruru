import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const PARTS = "h3, p, li, button, a";
const STILL = 8;
const SETTLING_MS = 800;

interface Spot {
  words: string;
  nth: number;
  below: number;
}

/** Only the first words, because a narrow column shortens names. */
function wordsOf(part: Element): string {
  const said = part.getAttribute("aria-label");
  if (said) return said;
  const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const words = texts.currentNode.nodeValue?.trim();
    if (words) return words;
  }
  return "";
}

function spotIn(view: Element): Spot | null {
  if (view.scrollTop <= STILL) return null;
  const { top } = view.getBoundingClientRect();
  const parts = [...view.querySelectorAll(PARTS)];
  const at = parts.findIndex((part) => wordsOf(part) !== "" && part.getBoundingClientRect().top >= top);
  if (at === -1) return null;
  const words = wordsOf(parts[at]);
  const nth = parts.slice(0, at).filter((part) => wordsOf(part) === words).length;
  return { words, nth, below: parts[at].getBoundingClientRect().top - top };
}

function show(view: Element, { words, nth, below }: Spot): void {
  const part = [...view.querySelectorAll(PARTS)].filter((item) => wordsOf(item) === words).at(nth);
  const off = part ? part.getBoundingClientRect().top - view.getBoundingClientRect().top - below : 0;
  if (Math.abs(off) > 0.5) view.scrollBy(0, off);
}

/** Folding the phone lays the page out again, so what was at the top is found by its words. */
export function useSpot(box: RefObject<HTMLElement | null>, columns: boolean): void {
  const spot = useRef<Spot | null>(null);
  const settled = useRef(0);
  const laid = useRef(columns);
  useLayoutEffect(() => {
    if (laid.current === columns) return;
    laid.current = columns;
    settled.current = performance.now() + SETTLING_MS;
    if (box.current && spot.current) show(box.current, spot.current);
  }, [box, columns]);
  useEffect(() => {
    const view = box.current;
    if (!view) return;
    const settling = () => performance.now() < settled.current;
    const again = () => {
      if (settling() && spot.current) show(view, spot.current);
    };
    const turned = () => {
      settled.current = performance.now() + SETTLING_MS;
      again();
    };
    const keep = () => {
      if (!settling()) spot.current = spotIn(view);
    };
    const taken = () => {
      settled.current = 0;
    };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(again);
    sizes?.observe(view);
    for (const part of view.children) sizes?.observe(part);
    view.addEventListener("scroll", keep, { passive: true });
    view.addEventListener("wheel", taken, { passive: true });
    view.addEventListener("pointerdown", taken);
    window.addEventListener("resize", turned);
    return () => {
      sizes?.disconnect();
      view.removeEventListener("scroll", keep);
      view.removeEventListener("wheel", taken);
      view.removeEventListener("pointerdown", taken);
      window.removeEventListener("resize", turned);
    };
  }, [box]);
}
