export const WAITING_FOR_FRIGATE = "Waiting for Frigate…";

export type FrigateProblem =
  | { kind: "waiting" }
  | { kind: "unreachable" }
  | { kind: "status"; status: number }
  | { kind: "unexpected" };

export function frigateProblem(error: string): FrigateProblem {
  if (error === WAITING_FOR_FRIGATE) return { kind: "waiting" };
  const status = /answered with HTTP (\d{3})/.exec(error);
  if (status) return { kind: "status", status: Number(status[1]) };
  if (error.startsWith("Frigate's answer was not understood")) return { kind: "unexpected" };
  return { kind: "unreachable" };
}
