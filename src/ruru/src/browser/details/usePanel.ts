import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useDrag } from "../../ui/useDrag";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";
import { useKeys } from "../keys";
import { useLayout } from "../layout";

export const GOING_MS = 360;

export function usePanel({ linked, inline, spread, quiet }: { linked: boolean; inline: boolean; spread: boolean; quiet: boolean }) {
  const settled = linked || inline;
  const { layout, drawers } = useLayout();
  const { showPanel } = usePlaceActions();
  const wanted = usePlacePart(({ panel }) => panel);
  const clip = usePlacePart((place) => place.clip !== null || place.wall !== null);
  const open = settled || (wanted && !(quiet && layout !== "desk"));
  const sheet = !settled && layout !== "desk";
  const drawer = sheet && drawers;
  const lifts = !drawers && (layout === "top" || layout === "table");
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
  useKeys({ d: () => showPanel(!wanted) }, { on: !settled && !quiet });
  useKeys({ Escape: close }, { on: !settled && !quiet && open && !clip });

  const before = useRef<HTMLElement | null>(null);
  const takes = sheet && open;
  useEffect(() => {
    if (!takes) return;
    before.current = document.activeElement as HTMLElement | null;
    const element = panel.current;
    element?.focus({ preventScroll: true });
    return () => {
      if (element?.contains(document.activeElement) || document.activeElement === document.body) before.current?.focus?.({ preventScroll: true });
    };
  }, [takes]);

  const down = useDrag({
    way: "down",
    onDrag: (by) => setMoved((now) => (by === null ? null : by > 0 || (now !== null && now >= 0) ? by : now)),
    onDone: () => (tall ? setTall(false) : close()),
  });
  const up = useDrag({
    way: "up",
    onDrag: (by) => setMoved((now) => (by === null ? null : by > 0 || (now !== null && now <= 0) ? (by === 0 ? 0 : -by) : now)),
    onDone: () => setTall(true),
  });
  const aside = useDrag({ way: "right", onDrag: setMoved, onDone: close });
  const pulls = sheet && lifts;
  return {
    open,
    shows: open || leaving,
    sheet,
    drawer,
    columns: spread || (sheet && lifts),
    foot: !inline && !drawer && layout !== "side" && layout !== "low" && (!linked || layout === "desk"),
    panel,
    close,
    reveal: () => {
      if (drawer || layout === "low") close();
      setTall(false);
    },
    className: ["details", open && "is-open", settled && "is-inline", tall && "is-tall", moved !== null && "is-held"].filter(Boolean).join(" "),
    style: moved === null ? undefined : ({ "--details-moved": `${moved}px` } as CSSProperties),
    swipe: drawer ? aside : {},
    handle: pulls
      ? {
          onPointerDown: (event: Parameters<typeof down.onPointerDown>[0]) => {
            down.onPointerDown(event);
            if (!tall) up.onPointerDown(event);
          },
        }
      : {},
  };
}
