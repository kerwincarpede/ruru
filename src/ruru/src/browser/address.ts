import { useEffect, useSyncExternalStore } from "react";

/**
 * The browser app's addresses. src-tauri/src/remote/server.rs answers each of
 * them with the page (`is_page`), so they survive a reload.
 */
export const HOME = "/";
export const WALL = "/wall";
export const SETTINGS = "/settings";
export const INCIDENTS = "/incidents";

/** A page under Settings, by the last part of its address. */
export type SettingsPage = "frigate" | "home-assistant" | "host-controls" | "security-agent" | "appearance" | "remote-access" | "updates";

/** The pages under Settings, in the order they are listed. */
export const SETTINGS_PAGES: { page: SettingsPage; title: string }[] = [
  { page: "frigate", title: "Frigate" },
  { page: "home-assistant", title: "Home Assistant" },
  { page: "host-controls", title: "Host controls" },
  { page: "security-agent", title: "Security agent" },
  { page: "appearance", title: "Appearance" },
  { page: "remote-access", title: "Remote access" },
  { page: "updates", title: "Updates" },
];

export function settingsAddress(page: SettingsPage): string {
  return `${SETTINGS}/${page}`;
}

/** The Settings page at `path`, or null at the list of them or anywhere else. */
export function settingsPageAt(path: string): SettingsPage | null {
  return SETTINGS_PAGES.find(({ page }) => path.replace(/\/$/, "") === settingsAddress(page))?.page ?? null;
}

/** Where an incident opens. The security agent's messages link here too. */
export function incidentAddress(id: string): string {
  return `${INCIDENTS}/${id}`;
}

/** The incident at `path`, "" at the list of them, or null anywhere else. */
export function incidentAt(path: string): string | null {
  const [, id] = /^\/incidents(?:\/([^/]*))?\/?$/.exec(path) ?? [];
  return path.startsWith(INCIDENTS) ? (id ?? "") : null;
}

/** One of the app's sections. */
export type Section = typeof HOME | typeof INCIDENTS | typeof WALL | typeof SETTINGS;

/** The section `path` is in. */
export function sectionAt(path: string): Section {
  if (incidentAt(path) !== null) return INCIDENTS;
  if (path === HOME) return HOME;
  return path.replace(/\/$/, "") === WALL ? WALL : SETTINGS;
}

const listeners = new Set<() => void>();

/** The page that asks before another opens, and how it asks. */
let guard: { path: string; ask: (leave: () => void) => void } | null = null;

function tell(): void {
  for (const listener of listeners) listener();
}

/** Back or Forward was used, so the address has already changed. */
function onPop(): void {
  if (guard && window.location.pathname !== guard.path) {
    // Stay for now. The entry just before this new one is where they wanted to go.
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

/**
 * While `unsaved`, calls `ask` before another page opens, with what opens it.
 * Closing the tab or loading another website asks in the browser's own words.
 * Keep `ask` the same between renders.
 */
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

/** The path in the address bar, as it changes. */
export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

/** Opens `path` without loading the page again. Back returns to the last one. */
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
