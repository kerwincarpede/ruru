import { useEffect, useRef } from "react";
import { modalDepth, modalOpen } from "../ui/useModal";

const TYPING = "input:not([type=checkbox]), select, textarea, [contenteditable]";
const PRESSED_BY_SPACE = "button, a, summary, [role=button]";

type Keys = Record<string, (event: KeyboardEvent) => void>;

export function useKeys(keys: Keys, { over = false, on = true }: { over?: boolean; on?: boolean } = {}): void {
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    if (!on) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || document.querySelector('[role="menu"]') !== null || (over ? modalDepth() !== 1 : modalOpen())) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(TYPING) || (event.key === " " && target?.closest(PRESSED_BY_SPACE)?.matches(":focus-visible"))) return;
      const run = latest.current[event.key.length === 1 ? event.key.toLowerCase() : event.key];
      if (!run) return;
      event.preventDefault();
      run(event);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [over, on]);
}
