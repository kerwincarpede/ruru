import { useEffect, useSyncExternalStore } from "react";

export const HOME = "/";
export const WALL = "/wall";
export const SETTINGS = "/settings";
export const INCIDENTS = "/incidents";
export const DEVICE = "/device";

export type SettingsPage = "frigate" | "home-assistant" | "host-controls" | "security-agent" | "appearance" | "people" | "remote-access" | "updates";

export const SETTINGS_PAGES: { page: SettingsPage; title: string }[] = [
  { page: "frigate", title: "Frigate" },
  { page: "home-assistant", title: "Home Assistant" },
  { page: "host-controls", title: "Host controls" },
  { page: "security-agent", title: "Security agent" },
  { page: "appearance", title: "Appearance" },
  { page: "people", title: "People" },
  { page: "remote-access", title: "Remote access" },
  { page: "updates", title: "Updates" },
];

export function settingsAddress(page: SettingsPage): string {
  return `${SETTINGS}/${page}`;
}

export function settingsPageAt(path: string): SettingsPage | null {
  return SETTINGS_PAGES.find(({ page }) => path.replace(/\/$/, "") === settingsAddress(page))?.page ?? null;
}

export function incidentAddress(id: string): string {
  return `${INCIDENTS}/${id}`;
}

export function incidentAt(path: string): string | null {
  const [, id] = /^\/incidents(?:\/([^/]*))?\/?$/.exec(path) ?? [];
  return path.startsWith(INCIDENTS) ? (id ?? "") : null;
}

export type Section = typeof HOME | typeof INCIDENTS | typeof WALL | typeof SETTINGS;

export function sectionAt(path: string): Section {
  if (incidentAt(path) !== null) return INCIDENTS;
  if (path === HOME) return HOME;
  return path.replace(/\/$/, "") === WALL ? WALL : SETTINGS;
}

const listeners = new Set<() => void>();

let guard: { path: string; ask: (leave: () => void) => void } | null = null;

function tell(): void {
  for (const listener of listeners) listener();
}

function onPop(): void {
  if (guard && window.location.pathname !== guard.path) {
    window.history.pushState(null, "", guard.path);
    guard.ask(() => {
      guard = null;
      window.history.back();
    });
    return;
  }
  tell();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("popstate", onPop);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", onPop);
  };
}

export function useGuard(unsaved: boolean, ask: (leave: () => void) => void): void {
  useEffect(() => {
    if (!unsaved) return;
    guard = { path: window.location.pathname, ask };
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      guard = null;
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [unsaved, ask]);
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function takeCode(): { code: string | null; forget: () => void } {
  const { hash } = window.location;
  const forget = () => {
    if (hash && window.location.hash === hash) window.history.replaceState(null, "", window.location.pathname);
  };
  return { code: hash.slice(1) || null, forget };
}

export function replacePath(path: string): void {
  window.history.replaceState(null, "", path);
  tell();
}

export function openPath(path: string): void {
  if (path === window.location.pathname) return;
  if (guard) {
    guard.ask(() => {
      guard = null;
      openPath(path);
    });
    return;
  }
  window.history.pushState(null, "", path);
  document.documentElement.scrollTop = 0;
  tell();
}
