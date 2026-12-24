export const SCOUT_MS = 1000;
export const SPREAD_MS = 500;

interface Waiter {
  at: number;
  timer: ReturnType<typeof setTimeout>;
  go: (answered: boolean) => void;
}

const servers = new Map<string, Set<Waiter>>();

export function waitForServer(base: string, delay: number, go: (answered: boolean) => void): () => void {
  const waiters = servers.get(base) ?? new Set<Waiter>();
  servers.set(base, waiters);
  const waiter = { go } as Waiter;
  waiters.add(waiter);
  schedule(base, waiter, delay, false);
  sendScout(base);
  return () => {
    clearTimeout(waiter.timer);
    remove(base, waiter);
  };
}

export function serverAnswered(base: string): void {
  for (const waiter of servers.get(base) ?? []) schedule(base, waiter, Math.random() * SPREAD_MS, true);
}

function schedule(base: string, waiter: Waiter, delay: number, answered: boolean): void {
  clearTimeout(waiter.timer);
  waiter.at = Date.now() + delay;
  waiter.timer = setTimeout(() => {
    remove(base, waiter);
    waiter.go(answered);
  }, delay);
}

function remove(base: string, waiter: Waiter): void {
  const waiters = servers.get(base);
  if (!waiters?.delete(waiter)) return;
  if (waiters.size === 0) servers.delete(base);
  else sendScout(base);
}

function sendScout(base: string): void {
  const first = [...(servers.get(base) ?? [])].reduce((a, b) => (b.at < a.at ? b : a));
  if (first.at > Date.now() + SCOUT_MS) schedule(base, first, SCOUT_MS, false);
}
