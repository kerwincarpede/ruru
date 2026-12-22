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

/** What was asked for is no longer there, so asking again does not help. */
export class Gone extends Error {}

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

/**
 * Calls a Rust command by name. Rejects with its message when it fails. In a
 * browser, some also need `password`, the remote access password typed again.
 */
export async function invoke<T>(command: string, args: InvokeArgs = {}, password?: string): Promise<T> {
  if (!browser) return invokeTauri<T>(command, args);
  if (password !== undefined) return ask<T>(`confirmed/${command}`, { password, args });
  return ask<T>(`command/${command}`, args);
}

/** How long to wait before each new try to fetch the answer to slow work. */
const RETRIES_MS = [1000, 3000, 5000];

/** Posts what is safe to ask for twice, again when the connection drops, as a phone's does. */
async function postAgain(path: string, body: unknown): Promise<Response> {
  for (const wait of RETRIES_MS) {
    try {
      return await post(path, body);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return post(path, body);
}

/**
 * Waits until the server has the file at `path`, such as a clip Frigate has
 * yet to make. Rejects with the reason when there is none, which a `<video>`
 * would not say.
 */
export async function fileReady(path: string, signal?: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { Range: "bytes=0-0" }, signal });
  } catch {
    throw new Unreachable();
  }
  await checked(response);
}

/** Passes on an answer that is not an error. */
async function checked(response: Response): Promise<Response> {
  if (response.status >= 502 && response.status <= 504) throw new Unreachable();
  if (response.ok) return response;
  if (response.status === 401) {
    browser?.onSignedOut();
    throw new SignedOut();
  }
  const text = await response.text();
  throw response.status === 410 ? new Gone(text) : new Error(text);
}

/** Asks the server itself, not a command. Rejects with its message when it fails. */
async function ask<T>(action: string, body: unknown = {}): Promise<T> {
  let response = await post(action, body);
  // It takes long, so the server says what to ask for its answer with.
  while (response.status === 202) {
    const { work } = (await response.json()) as { work: string };
    response = await postAgain("work", { id: work });
  }
  return (await (await checked(response)).json()) as T;
}

/** How long to wait before asking for changes again once the server has refused, such as while Ruru restarts. */
export const CHANGES_RETRY_MS = 10_000;

const hearers = new Set<() => void>();
let changes: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;

/** Listens for changes while someone wants them and the page is in view. */
function followChanges(): void {
  clearTimeout(retry);
  const wanted = hearers.size > 0 && !document.hidden && typeof EventSource !== "undefined";
  if (!wanted) {
    changes?.close();
    changes = null;
    return;
  }
  if (changes) return;
  const source = new EventSource("/changes");
  changes = source;
  source.onmessage = () => {
    for (const hearer of [...hearers]) hearer();
  };
  source.onerror = () => {
    // It connects again by itself after a drop, but not after a refusal.
    if (source.readyState !== EventSource.CLOSED || changes !== source) return;
    changes = null;
    retry = setTimeout(followChanges, CHANGES_RETRY_MS);
  };
}

/**
 * Calls `hearer` as soon as the server says that an incident changed, which
 * src-tauri/src/remote/server.rs does at `/changes`. Returns what stops it.
 * Keep asking now and then too: a proxy can hold these back.
 */
export function onIncidentChange(hearer: () => void): () => void {
  if (hearers.size === 0) document.addEventListener("visibilitychange", followChanges);
  hearers.add(hearer);
  followChanges();
  return () => {
    hearers.delete(hearer);
    if (hearers.size === 0) document.removeEventListener("visibilitychange", followChanges);
    // Another page often wants them in the same moment, and then they go on.
    queueMicrotask(followChanges);
  };
}

/**
 * Signs this browser in, for 30 days when `keep` is set and otherwise for 12
 * hours. Rejects with the reason when the password is not right.
 */
export async function signIn(password: string, keep: boolean): Promise<void> {
  const response = await post("sign-in", { password, keep });
  if (!response.ok) throw new Error(await response.text());
}

/** Signs this browser out. */
export async function signOut(): Promise<void> {
  const response = await post("sign-out", {});
  // One whose session has already ended is signed out too.
  if (!response.ok && response.status !== 401) throw new Error(await response.text());
}

/** Mirrors `SignedInBrowser` in src-tauri/src/remote/auth.rs. */
export interface SignedInBrowser {
  id: string;
  /** Such as "Safari on iPhone". */
  name: string;
  /** It is this browser. */
  current: boolean;
  /** Seconds since 1970, as is `until`, when it is signed out. */
  lastUsed: number;
  until: number;
}

/** The browsers signed in: this one, then the last used first. */
export function signedInBrowsers(): Promise<SignedInBrowser[]> {
  return ask<SignedInBrowser[]>("browsers");
}

/** Signs another browser out. Resolves to those left. */
export function signOutBrowser(id: string): Promise<SignedInBrowser[]> {
  return ask<SignedInBrowser[]>("sign-out-browser", { id });
}
