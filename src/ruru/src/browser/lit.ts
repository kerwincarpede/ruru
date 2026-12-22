import { useState, type FocusEvent, type PointerEvent } from "react";
import { lookAt } from "./gaze";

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
