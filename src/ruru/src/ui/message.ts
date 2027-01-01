import { useLayoutEffect, useSyncExternalStore } from "react";

export const SHORT_MS = 2200;

export interface Shown {
  id: number;
  text: string;
  short: string;
  action: { label: string; run: () => void } | null;
}

let shown: Shown | null = null;
let beneath: { message: Shown; until: number } | null = null;
let ids = 0;
let until = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
let covers = 0;

function tell(): void {
  for (const listener of [...listeners]) listener();
}

function show(next: Shown | null, time = 0): void {
  clearTimeout(timer);
  shown = next;
  until = Date.now() + time;
  if (next) timer = setTimeout(pass, time);
  tell();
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

export function showMessage(text: string, undo?: () => void, time = SHORT_MS, short = text): void {
  if (undo) beneath = null;
  else if (shown?.action) beneath = { message: shown, until };
  ids += 1;
  const run = () => {
    clearMessage();
    undo?.();
  };
  show({ id: ids, text, short, action: undo ? { label: "Undo", run } : null }, time);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useMessage(): { shown: Shown | null; covered: boolean } {
  return { shown: useSyncExternalStore(subscribe, () => shown), covered: useSyncExternalStore(subscribe, () => covers > 0) };
}

export function useCoverMessage(): void {
  useLayoutEffect(() => {
    covers += 1;
    tell();
    return () => {
      covers -= 1;
      tell();
    };
  }, []);
}
