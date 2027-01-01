import { invoke as invokeTauri, type InvokeArgs } from "@tauri-apps/api/core";
import { heard, lost } from "./reach";

let browser: { onSignedOut: () => void } | null = null;

const KEPT = 4;
const kept = new Map<string, { stamp: string; text: string }>();

export function connectBrowser(onSignedOut: () => void): void {
  browser = { onSignedOut };
}

export function resetBridge(): void {
  kept.clear();
  browser = null;
}

export function inBrowser(): boolean {
  return browser !== null;
}

export class Unreachable extends Error {
  constructor() {
    super("Ruru can’t be reached. Check that it is running.");
  }
}

export class SignedOut extends Error {
  constructor() {
    super("Sign in again.");
  }
}

export class Gone extends Error {}

const gone = ({ status }: Response) => status >= 502 && status <= 504;

function unreachable(): Unreachable {
  lost();
  return new Unreachable();
}

async function post(path: string, body: unknown, more: Record<string, string> = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...more }, body: JSON.stringify(body), keepalive: document.hidden });
  } catch {
    throw unreachable();
  }
  if (gone(response)) throw unreachable();
  heard();
  return response;
}

export async function invoke<T>(command: string, args: InvokeArgs = {}, password?: string): Promise<T> {
  if (!browser) return invokeTauri<T>(command, args);
  if (password !== undefined) return ask<T>(`confirmed/${command}`, { password, args });
  return ask<T>(`command/${command}`, args);
}

export async function invokeKept<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!browser) return invokeTauri<T>(command, args);
  const key = `${command} ${JSON.stringify(args)}`;
  const before = kept.get(key);
  const response = await worked(await post(`command/${command}`, args, { "Ruru-Known": before?.stamp ?? "" }));
  kept.delete(key);
  if (response.status === 204 && before) {
    kept.set(key, before);
    return JSON.parse(before.text) as T;
  }
  const text = await (await checked(response)).text();
  const stamp = response.headers.get("Ruru-Stamp");
  if (stamp) kept.set(key, { stamp, text });
  for (const old of kept.keys()) {
    if (kept.size <= KEPT) break;
    kept.delete(old);
  }
  return JSON.parse(text) as T;
}

const RETRIES_MS = [1000, 3000, 5000];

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

export async function fileReady(path: string, signal?: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { Range: "bytes=0-0" }, signal });
  } catch {
    throw new Unreachable();
  }
  await checked(response);
}

async function checked(response: Response): Promise<Response> {
  if (gone(response)) throw new Unreachable();
  if (response.ok) return response;
  if (response.status === 401) {
    kept.clear();
    browser?.onSignedOut();
    throw new SignedOut();
  }
  const text = await response.text();
  throw response.status === 410 ? new Gone(text) : new Error(text);
}

async function worked(response: Response): Promise<Response> {
  while (response.status === 202) {
    const { work } = (await response.json()) as { work: string };
    response = await postAgain("work", { id: work });
  }
  return response;
}

async function ask<T>(action: string, body: unknown = {}): Promise<T> {
  const response = await worked(await post(action, body));
  return (await (await checked(response)).json()) as T;
}

export const CHANGES_RETRY_MS = 10_000;

const hearers = new Set<() => void>();
let changes: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;

function tellHearers(): void {
  for (const hearer of [...hearers]) hearer();
}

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
  source.onmessage = tellHearers;
  source.onerror = () => {
    if (changes !== source) return;
    if (source.readyState !== EventSource.CLOSED) return tellHearers();
    changes = null;
    retry = setTimeout(followChanges, CHANGES_RETRY_MS);
  };
}

export function onIncidentChange(hearer: () => void): () => void {
  if (hearers.size === 0) document.addEventListener("visibilitychange", followChanges);
  hearers.add(hearer);
  followChanges();
  return () => {
    hearers.delete(hearer);
    if (hearers.size === 0) document.removeEventListener("visibilitychange", followChanges);
    queueMicrotask(followChanges);
  };
}

export interface Session {
  name: string;
  access: "admin" | "incidents" | "incident";
}

export function openSession(incident: string | null, code: string | null): Promise<Session> {
  return ask<Session>("session", { incident, code });
}

export async function signInWithCode(code: string): Promise<void> {
  await ask("use-code", { code });
}

export async function signIn(password: string, keep: boolean): Promise<void> {
  const response = await post("sign-in", { password, keep });
  if (!response.ok) throw new Error(await response.text());
}

export async function signOut(): Promise<void> {
  kept.clear();
  const response = await post("sign-out", {});
  if (!response.ok && response.status !== 401) throw new Error(await response.text());
}
