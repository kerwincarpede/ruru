import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const open: HTMLElement[] = [];

export function modalOpen(): boolean {
  return open.length > 0 || document.querySelector('[aria-modal="true"]') !== null;
}

export function modalDepth(): number {
  return Math.max(open.length, document.querySelectorAll('[aria-modal="true"]').length);
}

export function useModal<T extends HTMLElement>(onClose: () => void, on = true, given?: RefObject<T | null>): RefObject<T | null> {
  const own = useRef<T>(null);
  const box = given ?? own;
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const element = box.current;
    if (!on || !element) return;
    const before = document.activeElement as HTMLElement | null;
    open.push(element);
    (element.querySelector<HTMLElement>("[data-autofocus]") ?? element).focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (open[open.length - 1] !== element || document.querySelector('[role="menu"]') || element.querySelector('[aria-modal="true"]') || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.closest("[inert]") === null && item.checkVisibility?.() !== false);
      const [first, last] = [items[0], items[items.length - 1]];
      const at = document.activeElement;
      if (!first) event.preventDefault();
      else if (!element.contains(at) || (event.shiftKey ? at === first || at === element : at === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      open.splice(open.indexOf(element), 1);
      before?.focus?.({ preventScroll: true });
    };
  }, [on, box]);
  return box;
}
