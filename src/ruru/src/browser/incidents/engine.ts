import { exactClock } from "../../app/times";
import { createDrive, type Frame } from "./drive";
import type { Place } from "./place";
import { between, carried, pointFor, type Laid, type Point } from "./timeline";

const TOUCH_REST = 120;
const WHEEL_REST = 320;
const NEAR_HEAD = 23;
const OWN_SCROLL = 1.5;

export interface Parts {
  scroller: HTMLElement;
  list: HTMLElement;
  playhead: HTMLElement;
  clock: HTMLElement;
}

interface Outside {
  scrub: (id: string, at: number) => void;
  onRest: () => void;
}

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function createEngine({ scroller, list, playhead, clock }: Parts, { scrub, onRest }: Outside) {
  const drive = createDrive();
  let laid: Laid | null = null;
  let cards: HTMLElement[] = [];
  let labels: HTMLElement[] = [];
  let under: boolean[] = [];
  let mode: "still" | "scroll" | "hold" = "still";
  let hand: "touch" | "wheel" | null = null;
  let target: Point | null = null;
  let row = -1;
  let scrolled = 0;
  let told = "";
  let words = "";
  let frame = 0;
  let last = 0;
  let rest: ReturnType<typeof setTimeout> | undefined;

  const pointOf = ({ item, moment }: Place) => (laid && item ? pointFor(laid.geometry.points, laid.ids.indexOf(item.id), moment?.at ?? null) : null);
  const keyOf = ({ row: index, at }: Point) => `${laid?.ids[index]} ${at}`;

  const tell = () => {
    const point = drive.nearest();
    const id = point && laid?.ids[point.row];
    if (!point || !id || keyOf(point) === told) return;
    told = keyOf(point);
    scrub(id, point.at);
  };

  const put = ({ y, offset, head, scroll, at }: Frame) => {
    if (!laid) return;
    const { boxes } = laid.geometry;
    list.style.transform = `translate3d(0, ${-offset}px, 0)`;
    playhead.style.transform = `translate3d(0, ${head}px, 0)`;
    const text = exactClock(target?.at ?? at);
    if (text !== words) clock.textContent = words = text;
    const now = (target ?? drive.nearest())?.row ?? -1;
    if (now !== row) cards[row]?.style.removeProperty("transform");
    row = now;
    const box = boxes[row];
    if (box) cards[row]?.style.setProperty("transform", `translateY(${between(y - box.y - box.card / 2, 0, Math.max(0, box.height - box.card)).toFixed(1)}px)`);
    boxes.forEach(({ label }, index) => {
      const near = Math.abs(label - y) < NEAR_HEAD;
      if (near !== (under[index] ?? false)) labels[index]?.classList.toggle("is-under", near);
      under[index] = near;
    });
    if (mode !== "scroll" && Math.abs(scroll - scrolled) >= 1) {
      scrolled = scroll;
      scroller.scrollTop = scroll;
    }
  };

  const shortened = () => hand === null && scrolled > scroller.scrollTop && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
  const resized = () => hand === null && laid !== null && scroller.clientHeight !== laid.geometry.view;
  const ownScroll = () => mode === "still" && (Math.abs(scroller.scrollTop - scrolled) <= OWN_SCROLL || shortened() || resized());

  const run = (now: number) => {
    const state = drive.tick(last ? (now - last) / 1000 : 1 / 60);
    last = now;
    if (mode === "hold") tell();
    put(state);
    const going = !state.still || mode === "hold";
    frame = going ? requestAnimationFrame(run) : 0;
    if (!going) last = 0;
  };
  const wake = () => {
    if (!frame) frame = requestAnimationFrame(run);
  };

  const goTo = (point: Point) => {
    target = point;
    drive.go(point.y, !calm());
    if (calm()) put(drive.tick(0));
    wake();
  };
  const settle = () => {
    clearTimeout(rest);
    mode = "still";
    hand = null;
    const point = drive.nearest();
    if (point) goTo(point);
    onRest();
  };
  const settleSoon = (wait: number) => {
    clearTimeout(rest);
    rest = setTimeout(settle, wait);
  };

  return {
    busy: () => mode !== "still" || hand === "touch",
    lay: (next: Laid, elements: { cards: HTMLElement[]; labels: HTMLElement[] }, place: Place) => {
      for (const card of cards) card.style.removeProperty("transform");
      for (const label of labels) label.classList.remove("is-under");
      const going = laid && drive.going() ? carried(laid, next, drive.where()) : null;
      laid = next;
      ({ cards, labels } = elements);
      under = [];
      row = -1;
      const point = pointOf(place);
      if (mode === "still") {
        target = point;
        told = point ? keyOf(point) : "";
      }
      drive.lay(next.geometry, point, going);
      scrolled = scroller.scrollTop;
      put(drive.tick(0));
      wake();
    },
    follow: (place: Place) => {
      const point = pointOf(place);
      if (!point) return;
      const mine = keyOf(point) === told;
      told = keyOf(point);
      if (mine && (mode !== "still" || target === point)) return;
      clearTimeout(rest);
      mode = "still";
      goTo(point);
    },
    scroll: () => {
      if (mode === "hold" || ownScroll()) return;
      mode = "scroll";
      target = null;
      scrolled = scroller.scrollTop;
      drive.scrollTo(scrolled);
      tell();
      wake();
      clearTimeout(rest);
      if (hand !== "touch") settleSoon(hand === "wheel" ? WHEEL_REST : TOUCH_REST);
    },
    touch: (on: boolean) => {
      hand = on ? "touch" : null;
      if (on) {
        drive.stop();
        clearTimeout(rest);
      } else if (mode === "scroll") settleSoon(TOUCH_REST);
      else if (mode === "still") settle();
    },
    wheel: () => {
      hand = "wheel";
      if (mode !== "still") return;
      drive.stop();
      settleSoon(WHEEL_REST);
    },
    grab: (y: number, there: boolean) => {
      clearTimeout(rest);
      mode = "hold";
      target = null;
      drive.grab(y, there);
      tell();
      wake();
    },
    drag: (y: number) => drive.drag(y),
    release: () => {
      if (mode !== "hold") return;
      drive.release();
      tell();
      settle();
    },
    stop: () => {
      cancelAnimationFrame(frame);
      clearTimeout(rest);
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;
