import { listen } from "@tauri-apps/api/event";
import type { AppInfo, UpdateChannel } from "./api";
import { inBrowser, invoke, Unreachable } from "./bridge";

/** An update this copy can install. */
export interface AvailableUpdate {
  version: string;
  /** Downloads and installs the update, then restarts Ruru on it. */
  install: () => Promise<void>;
}

/** The update channels, in the order Settings lists them, with what each one means. */
export const UPDATE_CHANNELS: { value: UpdateChannel; title: string; hint: string }[] = [
  { value: "stable", title: "Stable", hint: "Get updates after they’ve been tried on Edge." },
  { value: "edge", title: "Edge", hint: "Get every change as soon as it’s built. You may run into bugs." },
];

/** "Ruru 0.3.0", with "· Edge" after it on the Edge channel. */
export function versionLabel(info: AppInfo, channel: UpdateChannel): string {
  const label = `${info.name} ${info.version}`;
  return channel === "edge" ? `${label} · Edge` : label;
}

/**
 * The version `fake_update` in src-tauri/src/update.rs offers, or null.
 * Only a debug build run with RURU_FAKE_UPDATE set returns one.
 */
export function fakeUpdate(): Promise<string | null> {
  return invoke<string | null>("fake_update");
}

/**
 * The newer release on the saved update channel, or null when this copy is
 * up to date. Rejects with the reason when the check fails.
 */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  const fake = await fakeUpdate();
  if (fake) {
    // Nothing to download: installing a fake update just closes the prompt.
    return { version: fake, install: async () => {} };
  }
  const version = await invoke<string | null>("check_update");
  if (!version) return null;
  // A real update restarts Ruru before install_update returns.
  return { version, install: () => (inBrowser() ? installFromBrowser() : invoke<void>("install_update")) };
}

/** Mirrors `InstallState` in src-tauri/src/remote/commands.rs. */
export type InstallState = { state: "idle" } | { state: "running" } | { state: "failed"; message: string };

/** How often a browser asks how an install is going. */
export const INSTALL_POLL_MS = 2_000;

/**
 * Starts an install from a browser and waits until Ruru has restarted on
 * it. Restarting signs the browser out, which `invoke` reports, or leaves
 * nothing installing. Rejects with the reason when the install fails.
 */
async function installFromBrowser(): Promise<void> {
  await invoke<void>("install_update");
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, INSTALL_POLL_MS));
    let install: InstallState;
    try {
      install = await invoke<InstallState>("install_state");
    } catch (error) {
      if (error instanceof Unreachable) continue;
      throw error;
    }
    if (install.state === "failed") throw new Error(install.message);
    if (install.state === "idle") return;
  }
}

/**
 * Mirrors `UpdateStatus` in src-tauri/src/update.rs: what an install is
 * doing, whoever started it. `percent` is null while the size is unknown.
 */
export type UpdateStatus =
  | { state: "downloading"; version: string; percent: number | null }
  | { state: "installing"; version: string }
  | { state: "failed"; version: string; message: string; automatic: boolean };

/**
 * Calls `handler` as an update downloads, installs or fails. Resolves to a
 * function that stops listening; a backend without events gives a no-op.
 */
export async function onUpdateStatus(handler: (status: UpdateStatus) => void): Promise<() => void> {
  try {
    return await listen<UpdateStatus>("update-status", (event) => handler(event.payload));
  } catch {
    return () => {};
  }
}

/** The startup check: like `checkForUpdate`, but a failed check is null. */
export async function findUpdate(): Promise<AvailableUpdate | null> {
  try {
    return await checkForUpdate();
  } catch {
    return null;
  }
}
