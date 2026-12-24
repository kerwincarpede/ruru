import { useSyncExternalStore } from "react";

export const SHORT_MS = 2200;
export const UNDO_MS = 10_000;
const UNDO = "Undo";

export interface Shown {
  id: number;
  text: string;
  action: { label: string; run: () => void } | null;
}

let shown: Shown | null = null;
let ids = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function show(next: Shown | null): void {
  clearTimeout(timer);
  shown = next;
  for (const listener of [...listeners]) listener();
}

export function clearMessage(): void {
  show(null);
}

export function clearUndo(): void {
  if (shown?.action?.label === UNDO) show(null);
}

export function showMessage(text: string, undo?: () => void, label = UNDO): void {
  ids += 1;
  const run = undo && (() => {
    show(null);
    undo();
  });
  show({ id: ids, text, action: run ? { label, run } : null });
  timer = setTimeout(clearMessage, undo ? UNDO_MS : SHORT_MS);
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
