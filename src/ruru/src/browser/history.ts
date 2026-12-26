import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { whereAt, type Where } from "./address";

export const FOLLOW_MS = 340;
export const REFUSED_MS = 3000;

type Kept = Record<string, unknown>;

interface Entry {
  place: number;
  beneath: string | null;
  over: number;
  from: string | null;
  kept: Kept;
}

export interface Visit extends Where {
  turn: number;
}

interface Guard {
  visit: Where;
  ask: (leave: () => void) => void;
}

const listeners = new Set<() => void>();
const guards = new Set<Guard>();

const stateNow = () => window.history.state as Partial<Entry> | null;
const placeNow = () => ({ path: window.location.pathname, place: stateNow()?.place });

let entry = read(0);
let visit: Visit = { ...whereAt(window.location.pathname, entry.beneath), turn: 0 };
let seen = placeNow();
let returning = false;
let arriving: { path: string; kept: Kept } | null = null;
let landing: { path: string; kept: () => Kept } | null = null;
let following: { path: string; timer: ReturnType<typeof setTimeout> } | null = null;
let followed = -Infinity;

function read(place: number): Entry {
  const state = stateNow();
  return {
    place: state?.place ?? place,
    beneath: state?.beneath ?? null,
    over: state?.over ?? 0,
    from: state?.from ?? null,
    kept: state?.kept ?? {},
  };
}

function show(moved = true): void {
  seen = placeNow();
  visit = { ...whereAt(seen.path, entry.beneath), turn: visit.turn + (moved ? 1 : 0) };
  for (const listener of [...listeners]) listener();
}

function write(path: string): boolean {
  const { pathname, search, hash } = window.location;
  try {
    window.history.replaceState(entry, "", path === pathname ? path + search + hash : path);
    return true;
  } catch {
    return false;
  }
}

function settle(): void {
  if (!following) return;
  clearTimeout(following.timer);
  const { path } = following;
  following = null;
  if (write(path) && path !== seen.path) show(false);
}

function blockedBy(next: Where): Guard[] {
  return [...guards].filter((guard) => (guard.visit.over ? next.path !== guard.visit.path : next.beneath !== guard.visit.beneath));
}

function askAll(blocked: Guard[], leave: () => void): void {
  const step = (index: number) => {
    while (index < blocked.length && !guards.has(blocked[index])) index += 1;
    const guard = blocked[index];
    if (!guard) {
      for (const confirmed of blocked) guards.delete(confirmed);
      leave();
      return;
    }
    guard.ask(() => step(index + 1));
  };
  step(0);
}

function onPop(): void {
  if (returning) {
    returning = false;
    return;
  }
  const next = read(entry.place + 1);
  const blocked = blockedBy(whereAt(window.location.pathname, next.beneath));
  if (blocked.length > 0) {
    const away = next.place - entry.place;
    returning = true;
    window.history.go(-away);
    askAll(blocked, () => window.history.go(away));
    return;
  }
  if (following) {
    clearTimeout(following.timer);
    following = null;
  }
  const reached = landing?.path === window.location.pathname ? landing.kept() : null;
  entry = next;
  if (arriving) {
    entry = { ...entry, kept: { ...entry.kept, ...arriving.kept } };
    write(arriving.path);
    arriving = null;
  } else if (reached) {
    entry = { ...entry, kept: { ...entry.kept, ...reached } };
    write(window.location.pathname);
  } else if (stateNow()?.place === undefined) write(window.location.pathname);
  show();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("popstate", onPop);
    visitNow();
    if (seen.place === undefined) {
      write(window.location.pathname);
      seen = placeNow();
    }
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", onPop);
  };
}

export function visitNow(): Visit {
  const now = placeNow();
  if (!returning && (now.path !== seen.path || now.place !== seen.place)) {
    entry = read(entry.place + 1);
    seen = now;
    visit = { ...whereAt(now.path, entry.beneath), turn: visit.turn + 1 };
  }
  return visit;
}

export function useVisit(): Visit {
  return useSyncExternalStore(subscribe, visitNow);
}

export function usePath(): string {
  return useVisit().path;
}

export function openPath(path: string, kept: Kept = {}): void {
  settle();
  if (path === window.location.pathname) return;
  const now = visitNow();
  const next = whereAt(path, now.beneath);
  const beneath = next.over ? now.beneath : null;
  const blocked = blockedBy(next);
  if (blocked.length > 0) return askAll(blocked, () => openPath(path, kept));
  entry = { place: entry.place + 1, beneath, over: next.over ? entry.over + 1 : 0, from: now.path, kept };
  window.history.pushState(entry, "", path);
  show();
}

export function replacePath(path: string, kept?: Kept): void {
  settle();
  const now = visitNow();
  const next = whereAt(path, now.over ? entry.beneath : now.beneath);
  const blocked = blockedBy(next);
  if (blocked.length > 0) return askAll(blocked, () => replacePath(path, kept));
  entry = { ...entry, beneath: next.over ? (entry.beneath ?? (now.over ? null : now.beneath)) : null, over: next.over ? entry.over : 0, kept: kept ?? entry.kept };
  window.history.replaceState(entry, "", path);
  show();
}

export function followPath(path: string, kept: Kept = {}): void {
  entry = { ...entry, kept: { ...entry.kept, ...kept } };
  if (following) {
    following.path = path;
    return;
  }
  const put = () => {
    const wanted = following?.path ?? path;
    following = null;
    followed = Date.now();
    const moved = wanted !== seen.path;
    if (write(wanted)) {
      if (moved) show(false);
    } else following = { path: wanted, timer: setTimeout(put, REFUSED_MS) };
  };
  const wait = Math.min(FOLLOW_MS, FOLLOW_MS - (Date.now() - followed));
  if (wait <= 0) put();
  else following = { path, timer: setTimeout(put, wait) };
}

export function closeOver(to?: { path: string; kept: Kept }): void {
  settle();
  const now = visitNow();
  if (!now.over) return;
  if (entry.over === 0) return replacePath(to?.path ?? now.beneath, to?.kept ?? (landing?.path === now.beneath ? landing.kept() : undefined));
  const blocked = blockedBy({ ...now, path: now.beneath, over: null });
  if (blocked.length > 0) return askAll(blocked, () => closeOver(to));
  arriving = to ?? null;
  window.history.go(-entry.over);
}

export function landAt(path: string, kept: () => Kept): () => void {
  const mine = { path, kept };
  landing = mine;
  return () => {
    if (landing === mine) landing = null;
  };
}

export function goBackTo(path: string, kept?: Kept): void {
  settle();
  if (entry.from === path) {
    arriving = kept ? { path, kept } : null;
    window.history.back();
  } else replacePath(path, kept);
}

export function keptNow(): Kept {
  visitNow();
  return entry.kept;
}

export function keep(name: string, value: unknown): void {
  const now = visitNow();
  followPath(following?.path ?? now.path, { [name]: value });
}

export function useKept<T>(name: string, first: T): [T, (value: T) => void] {
  const [value, setValue] = useState(() => (keptNow()[name] as T | undefined) ?? first);
  const change = useCallback(
    (next: T) => {
      setValue(next);
      keep(name, next);
    },
    [name],
  );
  return [value, change];
}

export function useGuard(unsaved: boolean, askFirst: (leave: () => void) => void): void {
  useEffect(() => {
    if (!unsaved) return;
    const guard: Guard = { visit: visitNow(), ask: askFirst };
    guards.add(guard);
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      guards.delete(guard);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [unsaved, askFirst]);
}

export function takeCode(): { code: string | null; forget: () => void } {
  const { hash } = window.location;
  const forget = () => {
    if (hash && window.location.hash === hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  };
  return { code: hash.slice(1) || null, forget };
}
