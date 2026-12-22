import { useCallback, useEffect, useRef, useState } from "react";
import { SignedOut } from "../app/bridge";
import { message } from "../settings/securityText";

/** How often something that may change is read again. */
export const LIVE_MS = 3000;

/**
 * What `load` gives, read again every `every` milliseconds while the page is
 * in view. Keep `load` the same between renders. A failure leaves the last
 * value in place. `replace` puts in one that came another way, and `at` is
 * when the last came, in seconds since 1970.
 */
export function useLive<T>(load: () => Promise<T>, every: number): { value: T | null; at: number; error: string | null; replace: (value: T) => void } {
  const [{ value, at }, setValue] = useState<{ value: T | null; at: number }>({ value: null, at: 0 });
  const [error, setError] = useState<string | null>(null);
  // Counts the answers asked for, so a late one never undoes a newer one.
  const turn = useRef(0);

  const replace = useCallback((next: T) => {
    turn.current += 1;
    setValue({ value: next, at: Date.now() / 1000 });
    setError(null);
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const read = async () => {
      turn.current += 1;
      const mine = turn.current;
      const current = () => !stopped && mine === turn.current;
      try {
        const next = await load();
        if (current()) {
          setValue({ value: next, at: Date.now() / 1000 });
          setError(null);
        }
      } catch (failure) {
        if (current() && !(failure instanceof SignedOut)) setError(message(failure));
      }
      if (stopped) return;
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => void read(), every);
    };
    const look = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void read();
    };
    void read();
    document.addEventListener("visibilitychange", look);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [load, every]);

  return { value, at, error, replace };
}
