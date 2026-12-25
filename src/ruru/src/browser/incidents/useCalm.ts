import { useCallback, useEffect, useRef, useState } from "react";

const CALM_MS = 2600;

export function useCalm(on: boolean): { calm: boolean; wake: () => void; woke: () => boolean } {
  const [rested, setRested] = useState(false);
  const [turn, setTurn] = useState(0);
  const waking = useRef(false);
  const calm = on && rested;
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setRested(true), CALM_MS);
    return () => {
      clearTimeout(timer);
      setRested(false);
    };
  }, [on, turn]);
  const wake = useCallback(() => {
    waking.current = calm;
    setRested(false);
    setTurn((now) => now + 1);
  }, [calm]);
  const woke = useCallback(() => {
    const was = waking.current;
    waking.current = false;
    return was;
  }, []);
  return { calm, wake, woke };
}
