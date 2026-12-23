import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { cameraLabel } from "../app/frigate";
import { gridHeight, gridRows, type GridItem } from "../wall/layout";
import { boxOf, carried, placeOf, samePlaces, spanOf, step, stretched, type Plan, type Point } from "./arrange";
import { useWidth } from "./hooks";
import Icon from "./Icon";
import { scroller } from "./scroller";

export const HOLD_MS = 350;
const SLOP = { mouse: 4, touch: 10 };
const OUTSIDE = 80;
const EDGE = 72;

type How = "move" | "resize";

interface Held {
  camera: string;
  how: How;
  from: Point;
  at: Point;
}

interface Press {
  camera: string;
  how: How;
  touch: boolean;
  start: Point;
  last: Point;
  timer?: number;
  lifted: boolean;
}

function planOf(held: Held, items: GridItem[], width: number, lock: boolean): Plan | null {
  const one = step(width);
  const by = { x: (held.at.x - held.from.x) / one.x, y: (held.at.y - held.from.y) / one.y };
  if (held.how === "resize") return stretched(items, held.camera, by, lock);
  const tile = items.find((item) => item.i === held.camera);
  const below = held.at.y - gridHeight(width, gridRows(items));
  if (!tile || below > OUTSIDE) return null;
  return carried(items, held.camera, { x: held.at.x / one.x, y: below > 0 ? gridRows(items) : held.at.y / one.y }, { x: tile.x + by.x, y: tile.y + by.y });
}

interface BoardProps {
  items: GridItem[];
  picked: string | null;
  lock: boolean;
  busy: boolean;
  hint: string;
  onPick: (camera: string) => void;
  onPlace: (camera: string, plan: Plan) => void;
  onKey: (event: KeyboardEvent, camera: string) => void;
}

export default function Board({ items, picked, lock, busy, hint, onPick, onPlace, onKey }: BoardProps) {
  const [box, width] = useWidth(360);
  const [held, setHeld] = useState<Held | null>(null);
  const press = useRef<Press | null>(null);
  const about = useId();
  const rows = gridRows(items);
  const height = gridHeight(width, rows);
  const plan = held && planOf(held, items, width, lock);
  const carrying = held?.how === "move";

  const inside = (point: Point): Point => {
    const edge = box.current?.getBoundingClientRect();
    return { x: point.x - (edge?.left ?? 0), y: point.y - (edge?.top ?? 0) };
  };
  const follow = () => {
    const now = press.current;
    if (now?.lifted) setHeld((was) => was && { ...was, at: inside(now.last) });
  };
  const lift = (now: Press) => {
    now.lifted = true;
    const from = inside(now.start);
    onPick(now.camera);
    setHeld({ camera: now.camera, how: now.how, from, at: inside(now.last) });
    if (now.touch) navigator.vibrate?.(12);
  };
  const letGo = () => {
    window.clearTimeout(press.current?.timer);
    press.current = null;
    setHeld(null);
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>, camera: string, how: How) => {
    if (busy || !event.isPrimary || event.button !== 0) return;
    letGo();
    const start = { x: event.clientX, y: event.clientY };
    const touch = event.pointerType === "touch";
    const now: Press = { camera, how, touch, start, last: start, lifted: false };
    press.current = now;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (touch && how === "move") now.timer = window.setTimeout(() => lift(now), HOLD_MS);
  };
  const onPointerMove = (event: PointerEvent) => {
    const now = press.current;
    if (!now) return;
    now.last = { x: event.clientX, y: event.clientY };
    if (now.lifted) return follow();
    if (Math.hypot(now.last.x - now.start.x, now.last.y - now.start.y) < SLOP[now.touch ? "touch" : "mouse"]) return;
    if (now.touch && now.how === "move") letGo();
    else lift(now);
  };
  const onPointerUp = (event: PointerEvent) => {
    const now = press.current;
    if (now?.lifted && held) {
      const last = planOf({ ...held, at: inside({ x: event.clientX, y: event.clientY }) }, items, width, lock);
      if (last) onPlace(now.camera, last);
    }
    letGo();
  };

  const latest = useRef({ follow, letGo });
  useEffect(() => {
    latest.current = { follow, letGo };
  });
  useEffect(() => {
    const board = box.current;
    const keepStill = (event: TouchEvent) => {
      if (press.current?.lifted && event.cancelable) event.preventDefault();
    };
    board?.addEventListener("touchmove", keepStill, { passive: false });
    return () => {
      board?.removeEventListener("touchmove", keepStill);
      window.clearTimeout(press.current?.timer);
    };
  }, [box]);
  const lifted = held !== null;
  useEffect(() => {
    if (!lifted) return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") latest.current.letGo();
    };
    const onScroll = () => latest.current.follow();
    let frame = 0;
    const scroll = () => {
      const now = press.current;
      const edge = box.current?.getBoundingClientRect();
      if (now && edge) {
        const up = EDGE - now.last.y;
        const down = now.last.y - (window.innerHeight - EDGE);
        if (up > 0 && edge.top < EDGE) scroller().scrollBy(0, -up / 6);
        else if (down > 0 && edge.bottom > window.innerHeight - EDGE) scroller().scrollBy(0, down / 6);
      }
      frame = window.requestAnimationFrame(scroll);
    };
    frame = window.requestAnimationFrame(scroll);
    window.addEventListener("keydown", onEscape);
    window.addEventListener("scroll", onScroll, { capture: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onEscape);
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [lifted, box]);

  const pushed = (item: GridItem, index: number) => plan !== null && item.i !== held?.camera && item.i !== plan.onto && !samePlaces([item], [plan.next[index]]);

  return (
    <div className={`arrange${carrying ? " is-carrying" : ""}`} role="group" aria-label="Cameras on the wall" aria-describedby={hint}>
      <div ref={box} className="arrange-board" style={{ height, "--row": `${step(width).y}px` } as CSSProperties}>
        {held && plan?.spot && plan.spot.y < rows && <div className="arrange-spot" style={boxOf(plan.spot, width)} />}
        {items.map((item, index) => {
          const camera = item.i;
          const mine = held?.camera === camera;
          const shown = mine && held.how === "resize" && plan?.spot ? plan.spot : item;
          const place = boxOf(shown, width);
          const cell = ["arrange-cell", camera === picked && "is-chosen", mine && (carrying ? "is-carried" : "is-sized"), plan?.onto === camera && "is-target", pushed(item, index) && "is-pushed"];
          const lifting = mine && carrying && {
            transform: `translate(${held.at.x - held.from.x}px, ${held.at.y - held.from.y}px) scale(0.66)`,
            transformOrigin: `${held.from.x - place.left}px ${held.from.y - place.top}px`,
          };
          return (
            <div key={camera} className={cell.filter(Boolean).join(" ")} style={{ ...place, ...lifting }}>
              <button
                type="button"
                className="arrange-box"
                aria-label={cameraLabel(camera)}
                aria-describedby={`${about}-${index}`}
                aria-pressed={camera === picked}
                onFocus={() => onPick(camera)}
                onClick={() => onPick(camera)}
                onKeyDown={(event) => onKey(event, camera)}
                onPointerDown={(event) => onPointerDown(event, camera, "move")}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={letGo}
                onContextMenu={(event) => event.preventDefault()}
              >
                <Icon name="camera" />
                <span className="arrange-name">{cameraLabel(camera)}</span>
                <span id={`${about}-${index}`} className="arrange-about">
                  <span>{placeOf(item, rows)}</span> <span>{spanOf(shown.w)}</span>
                </span>
              </button>
              {mine && plan?.onto && <span className={`arrange-swap${held.at.x > width / 2 ? " is-end" : ""}`}>Swap with {cameraLabel(plan.onto)}</span>}
              <span
                className="arrange-corner"
                onPointerDown={(event) => onPointerDown(event, camera, "resize")}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={letGo}
              />
            </div>
          );
        })}
      </div>
      {carrying && <div className={`arrange-below${plan?.spot && plan.spot.y >= rows ? " is-target" : ""}`}>Move to the bottom</div>}
    </div>
  );
}
