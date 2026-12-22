import type { Assessment } from "../app/api";

/** The threat levels as people read them. */
export const LEVELS: Record<NonNullable<Assessment["threat"]>, string> = { none: "No threat", low: "Low threat", medium: "Medium threat", high: "High threat" };

/** What the page calls the computer Ruru runs on. */
export function computer(remote: boolean): string {
  return remote ? "Ruru’s computer" : "this computer";
}

/** The error's message for the user. Commands reject with a string. */
export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A moment in Unix seconds, in the user's own format. */
export function when(at: number): string {
  return new Date(at * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
