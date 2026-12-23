import { calm } from "./gaze";
import { scroller } from "./scroller";

export interface Reach {
  top: number;
  bottom: number;
}

const MARGIN = 16;

const around = (parts: Reach[]): Reach => ({ top: Math.min(...parts.map(({ top }) => top)), bottom: Math.max(...parts.map(({ bottom }) => bottom)) });

export function scrollFor(needed: Reach[], wanted: Reach[], room: Reach): number | null {
  const fits = ({ top, bottom }: Reach) => bottom - top + 2 * MARGIN <= room.bottom - room.top;
  let found = around(needed);
  if (!fits(found)) return needed.length > 1 ? null : found.top - MARGIN - room.top;
  for (const part of wanted) {
    const more = around([found, part]);
    if (fits(more)) found = more;
  }
  if (found.top - MARGIN < room.top) return found.top - MARGIN - room.top;
  return Math.max(0, found.bottom + MARGIN - room.bottom);
}

const present = (parts: (Element | null | undefined)[]) => parts.filter((part) => part instanceof Element).map((part) => part.getBoundingClientRect());

export function reveal(needed: (Element | null | undefined)[], wanted: (Element | null | undefined)[], above = 0): boolean {
  const over = (selector: string) => {
    const element = document.querySelector(selector);
    return element && getComputedStyle(element).position === "sticky" ? element.getBoundingClientRect().height : 0;
  };
  const top = (document.querySelector(".today")?.getBoundingClientRect().top ?? 0) + over(".incident-stage") + above;
  const bottom = document.querySelector(".incident-answer")?.getBoundingClientRect().top ?? window.innerHeight;
  const boxes = present(needed);
  const by = boxes.length > 0 ? scrollFor(boxes, present(wanted), { top, bottom }) : 0;
  if (by === null) return false;
  if (Math.abs(by) > 1) scroller().scrollBy?.({ top: by, behavior: calm() ? "instant" : "smooth" });
  return true;
}
