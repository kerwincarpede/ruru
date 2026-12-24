import { useSyncExternalStore } from "react";

export const SHORT_MS = 2200;
export const UNDO_MS = 10_000;

export interface Shown {
  id: number;
  text: string;
  action: { label: string; run: () => void } | null;
}

let shown: Shown | null = null;
let beneath: { message: Shown; until: number } | null = null;
let ids = 0;
let until = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function show(next: Shown | null, time = 0): void {
  clearTimeout(timer);
  shown = next;
  until = Date.now() + time;
  if (next) timer = setTimeout(pass, time);
  for (const listener of [...listeners]) listener();
}

function pass(): void {
  const back = beneath;
  beneath = null;
  const left = back ? back.until - Date.now() : 0;
  if (back && left > 0) show(back.message, left);
  else show(null);
}

export function clearMessage(): void {
  beneath = null;
  show(null);
}

export function clearUndo(): void {
  beneath = null;
  if (shown?.action) show(null);
}

export function showMessage(text: string, undo?: () => void, time = undo ? UNDO_MS : SHORT_MS): void {
  if (undo) beneath = null;
  else if (shown?.action) beneath = { message: shown, until };
  ids += 1;
  const run = () => {
    clearMessage();
    undo?.();
  };
  show({ id: ids, text, action: undo ? { label: "Undo", run } : null }, time);
}

export function useMessage(): Shown | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );
}
