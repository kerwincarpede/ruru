import { invoke as invokeTauri, type InvokeArgs } from "@tauri-apps/api/core";

/**
 * How the page reaches the Rust backend: straight through Tauri in Ruru's
 * window, or over HTTPS to src-tauri/src/remote/server.rs in a browser.
 */
let browser: { onSignedOut: () => void } | null = null;

/** Sends every command over HTTPS from now on. `onSignedOut` hears when the server wants the password again. */
export function connectBrowser(onSignedOut: () => void): void {
  browser = { onSignedOut };
}

/** Goes back to Tauri, for tests. */
export function resetBridge(): void {
  browser = null;
}

/** Whether this page runs in a browser, away from Ruru's window. */
export function inBrowser(): boolean {
  return browser !== null;
}

/** The server could not be reached, such as while Ruru restarts. */
export class Unreachable extends Error {
  constructor() {
    super("Ruru can’t be reached. Check that it is running.");
  }
}

/** The server wants the password again. */
export class SignedOut extends Error {
  constructor() {
    super("Sign in again.");
  }
}

async function post(path: string, body: unknown): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Unreachable();
  }
  // A proxy answers for a Ruru that is not running.
  if (response.status >= 502 && response.status <= 504) throw new Unreachable();
  return response;
}

/** Calls a Rust command by name. Rejects with its message when it fails. */
export async function invoke<T>(command: string, args: InvokeArgs = {}): Promise<T> {
  if (!browser) return invokeTauri<T>(command, args);
  const response = await post(`command/${command}`, args);
  if (response.ok) return (await response.json()) as T;
  if (response.status === 401) {
    browser.onSignedOut();
    throw new SignedOut();
  }
  throw new Error(await response.text());
}

/** Signs this browser in. Rejects with the reason when the password is not right. */
export async function signIn(password: string): Promise<void> {
  const response = await post("sign-in", { password });
  if (!response.ok) throw new Error(await response.text());
}

/** Signs this browser out. */
export async function signOut(): Promise<void> {
  await post("sign-out", {});
}
