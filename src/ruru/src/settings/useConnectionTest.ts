import { useState } from "react";
import { message } from "./securityText";

type Result<T> = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; value: T } | { kind: "failed"; message: string };

export function useConnectionTest<T = void>(onStart?: () => void) {
  const [test, setTest] = useState<Result<T>>({ kind: "idle" });
  const reset = () => setTest({ kind: "idle" });
  const run = async (check: () => Promise<T>) => {
    const pending = { kind: "testing" } as const;
    onStart?.();
    setTest(pending);
    const finish = (result: Result<T>) => setTest((current) => (current === pending ? result : current));
    try {
      finish({ kind: "ok", value: await check() });
    } catch (error) {
      finish({ kind: "failed", message: message(error) });
    }
  };
  return { test, run, reset };
}

export type ConnectionTest = ReturnType<typeof useConnectionTest<void>>;
