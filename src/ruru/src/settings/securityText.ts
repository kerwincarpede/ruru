import type { Assessment } from "../app/api";

export const LEVELS: Record<NonNullable<Assessment["threat"]>, string> = { none: "No threat", low: "Low threat", medium: "Medium threat", high: "High threat" };

export type Test = { kind: "idle" } | { kind: "testing" } | { kind: "ok" } | { kind: "failed"; message: string };

export function computer(remote: boolean): string {
  return remote ? "Ruru’s computer" : "this computer";
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function when(at: number): string {
  return new Date(at * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
