import { useLayoutEffect, useRef, type RefObject } from "react";
import { keep, keptNow } from "./history";

export function useKeptScroll<T extends HTMLElement>(page: string, name = "scroll"): RefObject<T | null> {
  const box = useRef<T>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const top = keptNow()[name];
    element.scrollTop = typeof top === "number" ? top : 0;
    const onScroll = () => keep(name, Math.round(element.scrollTop));
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [page, name]);
  return box;
}
