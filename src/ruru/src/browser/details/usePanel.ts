import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useDrag } from "../../ui/useDrag";
import { useModal } from "../../ui/useModal";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";
import { useKeys } from "../keys";
import { useLayout } from "../layout";

export const GOING_MS = 360;

export function usePanel({ linked, inline, spread, quiet }: { linked: boolean; inline: boolean; spread: boolean; quiet: boolean }) {
  const settled = linked || inline;
  const { layout } = useLayout();
  const { showPanel } = usePlaceActions();
  const wanted = usePlacePart(({ panel }) => panel);
  const clip = usePlacePart((place) => place.clip !== null || place.wall !== null);
  const phone = layout === "phone";
  const open = settled || (wanted && !(quiet && layout !== "desk"));
  const sheet = !settled && layout !== "desk";
  const lifts = layout === "top" || layout === "table";
  const [tall, setTall] = useState(false);
  const [moved, setMoved] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [was, setWas] = useState(open);
  if (was !== open) {
    setWas(open);
    setLeaving(!open);
    if (!open) setTall(false);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(false), GOING_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const close = useCallback(() => showPanel(false), [showPanel]);
  const panel = useRef<HTMLElement>(null);
  useModal(close, sheet && phone && open, panel);
  useKeys({ d: () => showPanel(!wanted) }, { on: !settled && !quiet });
  useKeys({ Escape: close }, { on: !settled && !quiet && open && !clip });

  const before = useRef<HTMLElement | null>(null);
  const takes = sheet && !phone && open;
  useEffect(() => {
    if (!takes) return;
    before.current = document.activeElement as HTMLElement | null;
    const element = panel.current;
    element?.focus({ preventScroll: true });
    return () => {
      if (element?.contains(document.activeElement) || document.activeElement === document.body) before.current?.focus?.({ preventScroll: true });
    };
  }, [takes]);

  const down = useDrag({ way: "down", onDrag: setMoved, onDone: () => (tall ? setTall(false) : close()) });
  const up = useDrag({ way: "up", onDrag: (by) => setMoved(by === null ? null : -by), onDone: () => setTall(true) });
  const pulls = sheet && (phone || lifts);
  return {
    open,
    shows: open || leaving,
    sheet,
    phone,
    columns: spread || (sheet && lifts),
    foot: !inline && layout !== "side" && layout !== "low" && (!linked || layout === "desk"),
    panel,
    close,
    reveal: () => {
      if (phone || layout === "low") close();
      setTall(false);
    },
    className: ["details", open && "is-open", settled && "is-inline", tall && "is-tall", moved !== null && "is-held"].filter(Boolean).join(" "),
    style: moved === null ? undefined : ({ "--details-moved": `${moved}px` } as CSSProperties),
    handle: pulls
      ? {
          onPointerDown: (event: Parameters<typeof down.onPointerDown>[0]) => {
            down.onPointerDown(event);
            if (lifts && !tall) up.onPointerDown(event);
          },
        }
      : {},
  };
}
