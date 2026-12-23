import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { IncidentDetail, IncidentPicture } from "../app/api";
import Dialog from "../app/Dialog";
import { cameraLabel } from "../app/frigate";
import { exactClock } from "../app/times";
import Icon from "./Icon";
import { pictureAddress } from "./incidentData";
import type { Watching } from "./watching";
import { CLOSER, kept, turned, WHOLE, zoomed, type Size, type View } from "./zoom";

const TWICE_MS = 320;
const NEAR = 30;
const STILL = 8;
const NUDGE = 80;

interface Hand {
  points: Map<number, { x: number; y: number }>;
  from: { x: number; y: number; at: number };
  moved: boolean;
  pinched: boolean;
  tapped: { x: number; y: number; at: number } | null;
}

function textFor(incident: IncidentDetail, picture: IncidentPicture): string {
  const steps = incident.report?.diagram?.steps ?? [];
  return steps.find((step) => step.seen && step.cites.some((cite) => "picture" in cite && cite.picture === picture.token))?.text ?? "";
}

interface Seen {
  token: string;
  view: View;
}

interface LightboxProps {
  incident: IncidentDetail;
  watching: Watching;
  picture: IncidentPicture;
  onClose: () => void;
}

export default function Lightbox({ incident, watching, picture, onClose }: LightboxProps) {
  const { pictures } = incident;
  const place = pictures.indexOf(picture);
  const area = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<Seen>({ token: picture.token, view: WHOLE });
  const now = useRef<Seen>(seen);
  const [swiped, setSwiped] = useState(0);
  const [held, setHeld] = useState(false);
  const hand = useRef<Hand>({ points: new Map(), from: { x: 0, y: 0, at: 0 }, moved: false, pinched: false, tapped: null });
  const view = seen.token === picture.token ? seen.view : WHOLE;
  const close = view.scale > 1;
  const text = textFor(incident, picture);

  const sizes = (): [Size, Size] => {
    const box = area.current?.getBoundingClientRect() ?? { width: 0, height: 0 };
    const image = area.current?.querySelector<HTMLImageElement>("[data-current]");
    return [{ width: box.width, height: box.height }, { width: image?.naturalWidth ?? 0, height: image?.naturalHeight ?? 0 }];
  };
  const middleOf = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const box = area.current?.getBoundingClientRect();
    return box ? { x: clientX - box.x - box.width / 2, y: clientY - box.y - box.height / 2 } : { x: 0, y: 0 };
  };
  const looking = () => (now.current.token === picture.token ? now.current.view : WHOLE);
  const look = (next: View) => {
    now.current = { token: picture.token, view: next };
    setSeen(now.current);
  };
  const zoomBy = (by: number, at = { x: 0, y: 0 }) => look(zoomed(looking(), by, at, ...sizes()));
  const pan = (x: number, y: number) => {
    const from = looking();
    look(kept({ ...from, x: from.x + x, y: from.y + y }, ...sizes()));
  };
  const turn = (direction: -1 | 1) => {
    const next = pictures[place + direction];
    if (next) watching.showPicture(next.token);
  };
  const toggle = (at?: { x: number; y: number }) => (close ? look(WHOLE) : zoomBy(CLOSER, at));

  const latest = useRef<{ onKey: (event: KeyboardEvent) => void; onWheel: (event: WheelEvent) => void; onClose: () => void }>({ onKey: () => {}, onWheel: () => {}, onClose });
  useEffect(() => {
    latest.current = {
      onClose,
      onWheel: (event) => {
        event.preventDefault();
        zoomBy(event.deltaY < 0 ? 1.2 : 1 / 1.2, middleOf(event));
      },
      onKey: (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const ways: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
        const way = ways[event.key];
        if (way && close) pan(way[0] * NUDGE, way[1] * NUDGE);
        else if (way?.[0]) turn(way[0] < 0 ? 1 : -1);
        else if (event.key === "+" || event.key === "=") zoomBy(1.5);
        else if (event.key === "-") zoomBy(1 / 1.5);
        else if (event.key === "0") look(WHOLE);
        else return;
        event.preventDefault();
      },
    };
  });
  useEffect(() => {
    const element = area.current;
    const onKey = (event: KeyboardEvent) => latest.current.onKey(event);
    const onWheel = (event: WheelEvent) => latest.current.onWheel(event);
    window.addEventListener("keydown", onKey);
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      element?.removeEventListener("wheel", onWheel);
    };
  }, []);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add("is-covered");
    return () => root.classList.remove("is-covered");
  }, []);
  useEffect(() => {
    const whole = area.current?.closest(".picture-full");
    let filled = false;
    const onChange = () => {
      if (document.fullscreenElement) filled = true;
      else if (filled) latest.current.onClose();
    };
    document.addEventListener("fullscreenchange", onChange);
    if (document.fullscreenEnabled) whole?.requestFullscreen().catch(() => {});
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const { points } = hand.current;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.size === 1) Object.assign(hand.current, { from: { x: event.clientX, y: event.clientY, at: event.timeStamp }, moved: false, pinched: false });
    else {
      hand.current.pinched = true;
      setSwiped(0);
    }
    setHeld(true);
  };
  const onPointerMove = (event: PointerEvent) => {
    const { points, from, pinched } = hand.current;
    const before = points.get(event.pointerId);
    if (!before) return;
    const after = { x: event.clientX, y: event.clientY };
    const other = [...points].find(([id]) => id !== event.pointerId)?.[1];
    points.set(event.pointerId, after);
    if (Math.hypot(after.x - from.x, after.y - from.y) > STILL) hand.current.moved = true;
    if (other) {
      const apart = (point: { x: number; y: number }) => Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
      const middle = (point: { x: number; y: number }) => middleOf({ clientX: (point.x + other.x) / 2, clientY: (point.y + other.y) / 2 });
      const [old, now] = [middle(before), middle(after)];
      const next = zoomed(looking(), apart(after) / apart(before), old, ...sizes());
      look(kept({ ...next, x: next.x + now.x - old.x, y: next.y + now.y - old.y }, ...sizes()));
    } else if (looking().scale > 1) pan(after.x - before.x, after.y - before.y);
    else if (!pinched && hand.current.moved) setSwiped((after.x - from.x) * (pictures[place + (after.x < from.x ? 1 : -1)] ? 1 : 0.25));
  };
  const onPointerUp = (event: PointerEvent) => {
    const { points, from, moved, pinched, tapped } = hand.current;
    if (!points.delete(event.pointerId) || points.size > 0) return;
    setHeld(false);
    setSwiped(0);
    if (event.type === "pointercancel") return;
    if (!moved && !pinched) {
      const again = tapped && event.timeStamp - tapped.at < TWICE_MS && Math.hypot(event.clientX - tapped.x, event.clientY - tapped.y) < NEAR;
      if (again) toggle(middleOf(event));
      hand.current.tapped = again ? null : { x: event.clientX, y: event.clientY, at: event.timeStamp };
      return;
    }
    if (close || pinched) return;
    const direction = turned(event.clientX - from.x, event.timeStamp - from.at, area.current?.clientWidth ?? 0);
    if (direction !== 0) turn(direction);
  };

  return createPortal(
    <Dialog title="Picture" hideTitle className="picture-full" onClose={onClose}>
      <div ref={area} className={`picture-area${held ? " is-held" : ""}${close ? " is-close" : ""}`} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        {pictures.map((item, index) => {
          if (Math.abs(index - place) > 1) return null;
          const own = index === place;
          const at = own ? `translate(${swiped + view.x}px, ${view.y}px) scale(${view.scale})` : `translateX(calc(${(index - place) * 100}% + ${swiped}px))`;
          return <img key={item.token} data-current={own || undefined} src={pictureAddress(incident.id, item.token)} alt={own ? `Picture ${index + 1}, ${cameraLabel(item.camera)}, ${exactClock(item.at)}` : ""} aria-hidden={!own} draggable={false} style={{ transform: at }} />;
        })}
      </div>
      <div className="picture-bar">
        <p className="picture-words" aria-live="polite">
          <b className="moment">{exactClock(picture.at)}</b> <span>{cameraLabel(picture.camera)}</span> <small>{`Picture ${place + 1} of ${pictures.length}`}</small>
          {text && (
            <>
              {" "}
              <span className="picture-text">{text}</span>
            </>
          )}
        </p>
        <div className="picture-keys">
          <button type="button" className="browser-button is-square" aria-label="Previous picture" aria-keyshortcuts="ArrowLeft" aria-disabled={place === 0} onClick={() => turn(-1)}>
            <Icon name="previous" />
          </button>
          <button type="button" className="browser-button is-square" aria-label="Next picture" aria-keyshortcuts="ArrowRight" aria-disabled={place === pictures.length - 1} onClick={() => turn(1)}>
            <Icon name="next" />
          </button>
          <button type="button" className="browser-button is-square" aria-label={close ? "Show the whole picture" : "Zoom in on the picture"} title={close ? "The arrow keys move the picture" : undefined} onClick={() => toggle()}>
            <Icon name={close ? "minus" : "plus"} />
          </button>
          <button type="button" className="browser-button is-square picture-close" aria-label="Close" title="Esc" data-autofocus onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
      </div>
    </Dialog>,
    document.querySelector(".browser") ?? document.body,
  );
}
