import { useSyncExternalStore } from "react";

/**
 * The browser app's addresses. src-tauri/src/remote/server.rs answers each of
 * them with the page (`is_page`), so they survive a reload.
 */
export const HOME = "/";
export const WALL = "/wall";
export const SETTINGS = "/settings";
export const INCIDENTS = "/incidents";

/** A page under Settings, by the last part of its address. */
export type SettingsPage = "frigate" | "home-assistant" | "appearance" | "remote-access" | "updates";

/** The pages under Settings, in the order they are listed. */
export const SETTINGS_PAGES: { page: SettingsPage; title: string }[] = [
  { page: "frigate", title: "Frigate" },
  { page: "home-assistant", title: "Home Assistant" },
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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

/** The path in the address bar, as it changes. */
export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

/** Opens `path` without loading the page again. Back returns to the last one. */
export function openPath(path: string): void {
  if (path === window.location.pathname) return;
  window.history.pushState(null, "", path);
  document.documentElement.scrollTop = 0;
  for (const listener of listeners) listener();
}
