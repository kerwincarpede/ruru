import { useSyncExternalStore } from "react";

export interface Reach {
  ok: boolean;
  last: number;
}

let reach: Reach = { ok: true, last: Date.now() / 1000 };
const listeners = new Set<() => void>();

function tell(next: Reach): void {
  const changed = next.ok !== reach.ok;
  reach = next;
  if (changed) for (const listener of [...listeners]) listener();
}

export function heard(): void {
  tell({ ok: true, last: Date.now() / 1000 });
}

export function lost(): void {
  if (reach.ok) tell({ ok: false, last: reach.last });
}

export function reachNow(): Reach {
  return reach;
}

export function onReach(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useReach(): Reach {
  useSyncExternalStore(onReach, () => reach.ok);
  return reach;
}
