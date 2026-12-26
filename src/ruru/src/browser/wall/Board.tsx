import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cameraLabel } from "../../app/frigate";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import Picture from "../../ui/Picture";
import { gridRows, type GridItem } from "../../wall/layout";
import { boardHeight, boxOf, carried, placeOf, samePlaces, spanOf, step, stretched, tallerFor, type Plan, type Point } from "./arrange";
import { useWidth } from "../hooks";

export const HOLD_MS = 350;
const SLOP = { mouse: 4, touch: 10 };
const OUTSIDE = 80;
const EDGE = 72;
const FINGER = 44;
const CARRIED = 0.66;
const LOW = 84;
const SHORT = 56;
const SLIM = 60;

type How = "move" | "resize";

interface Held {
  camera: string;
  how: How;
  from: Point;
  at: Point;
}

interface Press {
  pointer: number;
  camera: string;
  how: How;
  touch: boolean;
  start: Point;
  last: Point;
  timer?: number;
  lifted: boolean;
}

function planOf(held: Held, items: GridItem[], width: number, taller: number, lock: boolean): Plan | null {
  const one = step(width, taller);
  const by = { x: (held.at.x - held.from.x) / one.x, y: (held.at.y - held.from.y) / one.y };
  if (held.how === "resize") return stretched(items, held.camera, by, lock);
  const tile = items.find((item) => item.i === held.camera);
  const below = held.at.y - boardHeight(width, gridRows(items), taller);
  if (!tile || below > OUTSIDE) return null;
  return carried(items, held.camera, { x: held.at.x / one.x, y: below > 0 ? gridRows(items) : held.at.y / one.y }, { x: tile.x + by.x, y: tile.y + by.y });
}

interface BoardProps {
  items: GridItem[];
  picked: string | null;
  lock: boolean;
  busy: boolean;
  hint: string;
  touch: boolean;
  fill: boolean;
  pictures: ReadonlyMap<string, string>;
  down: string[];
  onPick: (camera: string) => void;
  onPlace: (camera: string, plan: Plan) => void;
  onKey: (event: KeyboardEvent, camera: string) => void;
}

export default function Board({ items, picked, lock, busy, hint, touch, fill, pictures, down, onPick, onPlace, onKey }: BoardProps) {
  const [box, width] = useWidth(360);
  const [held, setHeld] = useState<Held | null>(null);
  const press = useRef<Press | null>(null);
  const about = useId();
  const rows = gridRows(items);
  const taller = tallerFor(items, width, touch ? FINGER : 0, fill);
  const plan = held && planOf(held, items, width, taller, lock);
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
    const finger = event.pointerType === "touch";
    const now: Press = { pointer: event.pointerId, camera, how, touch: finger, start, last: start, lifted: false };
    press.current = now;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (finger && how === "move") now.timer = window.setTimeout(() => lift(now), HOLD_MS);
  };
  const onPointerMove = (event: PointerEvent) => {
    const now = press.current;
    if (now?.pointer !== event.pointerId) return;
    now.last = { x: event.clientX, y: event.clientY };
    if (now.lifted) return follow();
    if (Math.hypot(now.last.x - now.start.x, now.last.y - now.start.y) < SLOP[now.touch ? "touch" : "mouse"]) return;
    if (now.touch && now.how === "move") letGo();
    else lift(now);
  };
  const cancel = (event: PointerEvent) => {
    if (press.current?.pointer === event.pointerId) letGo();
  };
  const onPointerUp = (event: PointerEvent) => {
    const now = press.current;
    if (now?.pointer !== event.pointerId) return;
    if (now.lifted && held) {
      const last = planOf({ ...held, at: inside({ x: event.clientX, y: event.clientY }) }, items, width, taller, lock);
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
      const page = box.current?.closest(".wall-page");
      if (now && edge && page) {
        const seen = page.getBoundingClientRect();
        const top = seen.top + EDGE;
        const bottom = (seen.bottom || window.innerHeight) - EDGE;
        if (now.last.y < top && edge.top < top) page.scrollBy(0, (now.last.y - top) / 6);
        else if (now.last.y > bottom && edge.bottom > bottom) page.scrollBy(0, (now.last.y - bottom) / 6);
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
    <div
      className={`wall-board${carrying ? " is-carrying" : ""}`}
      role="group"
      aria-label="Cameras on the wall"
      aria-describedby={hint}
    >
      <div ref={box} className="wall-board-tiles" style={{ height: boardHeight(width, rows, taller) }}>
        {held && plan?.spot && plan.spot.y < rows && <div className="wall-board-spot" style={boxOf(plan.spot, width, taller)} />}
        {items.map((item, index) => {
          const camera = item.i;
          const label = cameraLabel(camera);
          const mine = held?.camera === camera;
          const shown = mine && held.how === "resize" && plan?.spot ? plan.spot : item;
          const place = boxOf(shown, width, taller);
          const cell = ["wall-board-tile", camera === picked && "is-chosen", mine && (carrying ? "is-carried" : "is-sized"), plan?.onto === camera && "is-target", pushed(item, index) && "is-pushed", place.height <= LOW && "is-low", place.width <= SLIM && "is-slim"];
          const lifting = mine && carrying && {
            transform: `translate(${held.at.x - held.from.x}px, ${held.at.y - held.from.y}px) scale(${CARRIED})`,
            transformOrigin: `${held.from.x - place.left}px ${held.from.y - place.top}px`,
          };
          const off = down.includes(camera);
          const picture = off ? undefined : pictures.get(camera);
          const oneLine = place.height <= (picture ? SHORT : LOW);
          return (
            <div key={camera} className={cell.filter(Boolean).join(" ")} style={{ ...place, ...lifting }}>
              <button
                type="button"
                aria-label={label}
                aria-describedby={`${about}-${index}`}
                aria-pressed={camera === picked}
                onFocus={() => onPick(camera)}
                onClick={() => onPick(camera)}
                onKeyDown={(event) => onKey(event, camera)}
                onPointerDown={(event) => onPointerDown(event, camera, "move")}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={cancel}
                onLostPointerCapture={cancel}
                onContextMenu={(event) => event.preventDefault()}
              >
                {picture ? (
                  <Picture src={picture} eager />
                ) : (
                  <span className={`wall-board-none${off ? " is-down" : ""}`}>
                    <Icon name="camera" />
                    {off && "Down"}
                  </span>
                )}
                <span className="wall-board-name">
                  <Name key={String(oneLine)} oneLine={oneLine}>
                    {label}
                  </Name>
                </span>
                <span id={`${about}-${index}`} className="visually-hidden">
                  {placeOf(item, rows)} {spanOf(shown.w)}
                  {off && ", down"}
                </span>
              </button>
              {mine && plan?.onto && <span className={`wall-board-swap${held.at.x > width / 2 ? " is-end" : ""}`}>Swap with {cameraLabel(plan.onto)}</span>}
              {mine && held.how === "resize" && <span className="wall-board-size">{spanOf(shown.w)}</span>}
              <span
                className="wall-board-corner"
                onClick={() => onPick(camera)}
                onPointerDown={(event) => onPointerDown(event, camera, "resize")}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={cancel}
                onLostPointerCapture={cancel}
              />
            </div>
          );
        })}
        {carrying && <div className={`wall-board-below${plan?.spot && plan.spot.y >= rows ? " is-target" : ""}`}>Move to the bottom</div>}
      </div>
    </div>
  );
}
