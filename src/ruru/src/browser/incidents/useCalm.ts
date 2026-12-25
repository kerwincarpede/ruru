import { useCallback, useEffect, useRef, useState } from "react";

const CALM_MS = 2600;

export function useCalm(on: boolean): { calm: boolean; wake: () => void; woke: () => boolean } {
  const [rested, setRested] = useState(false);
  const [held, setHeld] = useState(false);
  const waking = useRef(false);
  const calm = on && rested;
  useEffect(() => {
    if (!held) return;
    const letGo = () => setHeld(false);
    window.addEventListener("pointerup", letGo, true);
    window.addEventListener("pointercancel", letGo, true);
    return () => {
      window.removeEventListener("pointerup", letGo, true);
      window.removeEventListener("pointercancel", letGo, true);
    };
  }, [held]);
  useEffect(() => {
    if (!on || held) return;
    const timer = setTimeout(() => setRested(true), CALM_MS);
    return () => {
      clearTimeout(timer);
      setRested(false);
    };
  }, [on, held]);
  const wake = useCallback(() => {
    waking.current = calm;
    setHeld(true);
  }, [calm]);
  const woke = useCallback(() => {
    const was = waking.current;
    waking.current = false;
    return was;
  }, []);
  return { calm, wake, woke };
}
