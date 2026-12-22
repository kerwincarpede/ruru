import { useCallback, useEffect, useRef, useState } from "react";
import { onIncidentChange, SignedOut } from "../app/bridge";
import { message } from "../settings/securityText";

/** How often something that may change is read again. */
export const LIVE_MS = 3000;

interface Live<T> {
  value: T | null;
  /** When the last answer came, in seconds since 1970. */
  at: number;
  error: string | null;
  /** Puts in a value that came another way. */
  replace: (value: T) => void;
}

/**
 * What `load` gives, read again every `every` milliseconds while the page is
 * in view, and at once when the server says that incidents changed if
 * `pushed`. Keep `load` the same between renders. A failure leaves the last
 * value in place.
 */
export function useLive<T>(load: () => Promise<T>, every: number, pushed = false): Live<T> {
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
    /** The question waiting for its answer, if any. */
    let asked: symbol | null = null;
    let again = false;
    const read = async () => {
      const question = Symbol();
      asked = question;
      window.clearTimeout(timer);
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
      if (asked !== question) return;
      asked = null;
      if (stopped || document.hidden) return;
      if (again) {
        again = false;
        void read();
      } else timer = window.setTimeout(() => void read(), every);
    };
    // Sleep can leave a question without an answer, so coming back asks anew.
    const look = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void read();
    };
    // One at a time otherwise: changes can come faster than answers, and each
    // new question would throw away the answer to the last.
    const hear = () => {
      if (asked) again = true;
      else look();
    };
    void read();
    document.addEventListener("visibilitychange", look);
    const unheard = pushed ? onIncidentChange(hear) : undefined;
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
      unheard?.();
    };
  }, [load, every, pushed]);

  return { value, at, error, replace };
}
