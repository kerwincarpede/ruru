import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { keepShare, keptShare, type Drawer } from "../details/kept";
import { between } from "./timeline";

const USUAL = 0.7;
const STEP = 0.05;
const LEAST_WIDTH = 312;
const FREE = 44;

const LABELS: Record<Drawer, string> = { timeline: "Width of the timeline", details: "Width of details" };

export default function Grip({ drawer }: { drawer: Drawer }) {
  const grip = useRef<HTMLDivElement>(null);
  const held = useRef<{ pointer: number; off: number; share: number | null } | null>(null);
  const sceneOf = () => grip.current?.closest<HTMLElement>(".scene");

  const put = useCallback(
    (share: number) => {
      grip.current?.closest<HTMLElement>(".scene")?.style.setProperty(`--${drawer}-share`, `${(share * 100).toFixed(2)}%`);
      grip.current?.setAttribute("aria-valuenow", String(Math.round(share * 100)));
    },
    [drawer],
  );

  useLayoutEffect(() => put(keptShare(drawer) ?? USUAL), [put, drawer]);

  const fit = (width: number, room: number) => between(width, Math.min(LEAST_WIDTH, room - FREE), room - FREE) / room;

  const settle = (share: number | null) => {
    keepShare(drawer, share);
    put(share ?? USUAL);
  };

  const widthAt = (x: number, scene: HTMLElement) => {
    const { left, right } = scene.getBoundingClientRect();
    return drawer === "timeline" ? x - left : right - x;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const scene = sceneOf();
    const width = event.currentTarget.parentElement?.getBoundingClientRect().width;
    if (event.button !== 0 || held.current || !scene || !width) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    held.current = { pointer: event.pointerId, off: width - widthAt(event.clientX, scene), share: null };
    scene.toggleAttribute("data-resizing", true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const scene = sceneOf();
    if (held.current?.pointer !== event.pointerId || !scene) return;
    held.current.share = fit(widthAt(event.clientX, scene) + held.current.off, scene.clientWidth);
    put(held.current.share);
  };

  const onEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (held.current?.pointer !== event.pointerId) return;
    if (held.current.share !== null) keepShare(drawer, held.current.share);
    held.current = null;
    sceneOf()?.toggleAttribute("data-resizing", false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const scene = sceneOf();
    const wider = drawer === "timeline" ? "ArrowRight" : "ArrowLeft";
    if (!scene || !["ArrowLeft", "ArrowRight"].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const share = (keptShare(drawer) ?? USUAL) + (event.key === wider ? STEP : -STEP);
    settle(fit(share * scene.clientWidth, scene.clientWidth));
  };

  return (
    <div
      ref={grip}
      className={`grip is-${drawer}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={LABELS[drawer]}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={USUAL * 100}
      title="Drag to resize. Double-tap to reset."
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
      onLostPointerCapture={onEnd}
      onDoubleClick={() => settle(null)}
      onKeyDown={onKeyDown}
    />
  );
}
