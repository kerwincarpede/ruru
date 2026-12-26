import { useRef, useState } from "react";
import { message } from "./securityText";

type Result<T> = { kind: "idle" } | { kind: "testing"; value?: T } | { kind: "ok"; value: T } | { kind: "failed"; message: string };

export function useConnectionTest<T = void>(onStart?: () => void) {
  const [test, setTest] = useState<Result<T>>({ kind: "idle" });
  const current = useRef<symbol | null>(null);
  const reset = () => {
    current.current = null;
    setTest({ kind: "idle" });
  };
  const run = async (check: () => Promise<T>) => {
    const request = Symbol();
    current.current = request;
    onStart?.();
    setTest((before) => ({ kind: "testing", value: before.kind === "ok" || before.kind === "testing" ? before.value : undefined }));
    try {
      const value = await check();
      if (current.current === request) setTest({ kind: "ok", value });
    } catch (error) {
      if (current.current === request) setTest({ kind: "failed", message: message(error) });
    }
  };
  return { test, run, reset };
}

export type ConnectionTest = ReturnType<typeof useConnectionTest<void>>;
