import { useSyncExternalStore } from "react";

export type Layout = "phone" | "low" | "desk" | "table" | "top" | "side";

export type Rail = "left" | "bottom";

export interface Space {
  width: number;
  height: number;
  coarse: boolean;
  folded: boolean;
}

export interface Arrangement {
  layout: Layout;
  rail: Rail;
  drawers: boolean;
}

const NAV = 62;
const UNDER_THE_PICTURE = 246;
const WIDE = 1000;
const TABLET = 1400;
const SQUARE = 1.2;

function layoutFor({ width, height, coarse, folded }: Space): Layout {
  if (height < 480 && width > 560) return "low";
  if (width < 600) return "phone";
  if (width > WIDE && !(coarse && width <= TABLET)) return "desk";
  if (folded && width > height) return "table";
  return height - NAV - (width * 9) / 16 >= UNDER_THE_PICTURE ? "top" : "side";
}

export function arrange(space: Space): Arrangement {
  const layout = layoutFor(space);
  const left = layout === "desk" || layout === "low" || (layout === "side" && space.width > WIDE);
  const square = space.coarse && space.width <= WIDE && space.height < space.width * SQUARE;
  return { layout, rail: left ? "left" : "bottom", drawers: layout === "phone" || (square && (layout === "top" || layout === "side")) };
}

const COARSE = "(pointer: coarse)";
const FOLDED = "(device-posture: folded)";

const matches = (query: string) => window.matchMedia?.(query).matches ?? false;

function measure(): Arrangement {
  return arrange({ width: window.innerWidth, height: window.innerHeight, coarse: matches(COARSE), folded: matches(FOLDED) });
}

let now: Arrangement = { layout: "desk", rail: "left", drawers: false };

const listeners = new Set<() => void>();

function refit(): void {
  const next = measure();
  const { dataset } = document.documentElement;
  dataset.layout = next.layout;
  dataset.rail = next.rail;
  if (next.layout === now.layout && next.rail === now.rail && next.drawers === now.drawers) return;
  now = next;
  for (const listener of listeners) listener();
}

export const layoutNow = () => now.layout;

export function startLayout(): () => void {
  const queries = [COARSE, FOLDED].map((query) => window.matchMedia?.(query));
  refit();
  window.addEventListener("resize", refit);
  for (const query of queries) query?.addEventListener("change", refit);
  return () => {
    window.removeEventListener("resize", refit);
    for (const query of queries) query?.removeEventListener("change", refit);
  };
}

export function useLayout(): Arrangement {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => now,
  );
}
