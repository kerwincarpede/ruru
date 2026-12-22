import { useState, type FocusEvent, type PointerEvent } from "react";
import { lookAt } from "./gaze";

/**
 * Pointing at an incident anywhere on a page lights it everywhere there, and
 * the owl looks at its mark. Spread `watch` on the page, and give what stands
 * for an incident `data-incident`.
 */
export function useLit() {
  const [lit, setLit] = useState<string | null>(null);
  const point = (target: EventTarget) => {
    const found = target instanceof Element ? target.closest<HTMLElement>("[data-incident]") : null;
    const id = found?.dataset.incident ?? null;
    if (id === lit) return;
    setLit(id);
    lookAt(id ? (document.querySelector(`.mark[data-incident="${id}"]`) ?? found) : null);
  };
  const watch = {
    onPointerOver: (event: PointerEvent) => {
      if (event.pointerType === "mouse") point(event.target);
    },
    onFocus: (event: FocusEvent) => point(event.target),
  };
  return { lit, watch };
}
