import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useLayout, type Layout, type Rail } from "../layout";
import { between } from "./timeline";

const PICTURE = 58;
const LEAST_PICTURE = 44;
const MOST_PICTURE = 118;
const WIDE = 16 / 9;
const GAP = 9;
const EDGES = 36;
const LEAST_WIDTH = 82;
const NAMES = 46;
const GLANCE = 62;
const DETAILS = 196;
const LINE = 1.42 * 15;
const NARROW = 740;
const OWN_ROW = 760;
const SPREAD = 480;

export interface Room {
  cameras: "none" | "row" | "wrap" | "names";
  columns: number;
  picture: number;
  glance: "none" | "line" | "tall";
  lines: number;
  inline: boolean;
  space: number;
}

const NOTHING: Room = { cameras: "none", columns: 3, picture: PICTURE, glance: "none", lines: 2, inline: false, space: 0 };

interface Wanted {
  cameras: number;
  glance: boolean;
  width: number;
  text: number;
  left: (room: Room) => number;
}

export function shareOut({ cameras, glance, width, text, left }: Wanted): Room {
  let room = NOTHING;
  let free = left(room);
  const attempt = (more: Partial<Room>): number => left({ ...room, ...more });
  const take = (more: Partial<Room>) => {
    room = { ...room, ...more };
    free = left(room);
  };

  if (cameras > 1) {
    let picture = PICTURE;
    let row = attempt({ cameras: "row" });
    while (row < 0 && picture + row >= LEAST_PICTURE) {
      picture = Math.floor(picture + row);
      row = attempt({ cameras: "row", picture });
    }
    if (row >= 0) take({ cameras: "row", picture });
    if (room.cameras === "row" && cameras > 3 && free >= EDGES) {
      const fits = [DETAILS, GLANCE, 1].flatMap((need) =>
        Array.from({ length: Math.min(cameras, 6) - 2 }, (_, index) => index + 3).filter(
          (columns) => (width - EDGES - GAP * (columns - 1)) / columns >= LEAST_WIDTH * text && attempt({ cameras: "wrap", columns }) >= need,
        ),
      );
      if (fits.length > 0) take({ cameras: "wrap", columns: fits[0] });
    }
    if (room.cameras === "none" && free >= NAMES) take({ cameras: "names" });
    if (room.cameras === "row" && free > 4 && free < DETAILS) {
      const most = cameras < 4 ? (width - EDGES - 8 * (cameras - 1)) / cameras / WIDE : width < NARROW ? 66 : MOST_PICTURE;
      const more = free < GLANCE ? free : Math.min(free - GLANCE, 46);
      const picture = Math.floor(Math.max(room.picture, Math.min(room.picture + more, MOST_PICTURE, most)));
      if (attempt({ picture }) >= 0) take({ picture });
    }
  }
  if (free >= DETAILS) return { ...room, inline: true };
  if (free < GLANCE || !glance) return { ...room, space: room.cameras === "names" ? Math.min(free, GLANCE) / 2 : 0 };
  const tall = free >= GLANCE + LINE * text * 2;
  return { ...room, glance: tall ? "tall" : "line", lines: Math.max(2, Math.floor((free - 34 - (tall ? 36 : 0)) / (LINE * text))) };
}

function apply(scene: HTMLElement, { cameras, columns, picture, glance, lines, inline, space }: Room): void {
  scene.dataset.cameras = cameras;
  scene.dataset.glance = glance;
  scene.toggleAttribute("data-inline", inline);
  scene.style.setProperty("--camera-columns", String(columns));
  scene.style.setProperty("--camera-picture", `${picture}px`);
  scene.style.setProperty("--camera-space", `${space}px`);
  scene.style.setProperty("--glance-lines", String(lines));
}

const shares = (layout: Layout) => layout === "top" || layout === "side" || layout === "table";

const textSize = () => parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;

function leftIn(scene: HTMLElement, layout: Layout): number {
  const strip = scene.querySelector(".cameras");
  const stage = scene.querySelector<HTMLElement>(".stage");
  const short = strip ? strip.scrollHeight - strip.clientHeight : 0;
  const squeezed = stage && layout === "side" ? Math.max(0, stage.offsetWidth / WIDE - stage.offsetHeight - 1) : 0;
  return (parseFloat(getComputedStyle(scene).gridTemplateRows.split(" ")[3]) || 0) - short - squeezed;
}

export function spreadOut(cameras: number, width: number, text: number): Room & { own: boolean } {
  return { ...NOTHING, cameras: cameras > 1 ? "wrap" : "none", columns: between(cameras, 3, 5), own: cameras > 3 && width < OWN_ROW * text };
}

function spreads(scene: HTMLElement, layout: Layout): boolean {
  const stage = scene.querySelector<HTMLElement>(".stage")?.offsetHeight ?? 0;
  return layout === "top" && scene.clientHeight - stage >= SPREAD * textSize();
}

const known = new Map<string, Room>();

export interface Fitting {
  key: string;
  cameras: number;
  linked: boolean;
  glance: (layout: Layout, rail: Rail) => boolean;
}

export function useRoom({ key, cameras, linked, glance }: Fitting): { scene: RefObject<HTMLDivElement | null>; inline: boolean; spread: boolean } {
  const scene = useRef<HTMLDivElement>(null);
  const { layout, rail } = useLayout();
  const [inline, setInline] = useState(false);
  const [spread, setSpread] = useState(false);
  const [turn, setTurn] = useState(0);
  const wanted = glance(layout, rail);

  useLayoutEffect(() => {
    void document.fonts?.ready.then(() => {
      known.clear();
      setTurn((now) => now + 1);
    });
    const element = scene.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let size = "";
    const sizes = new ResizeObserver(() => {
      const next = `${element.clientWidth}x${element.clientHeight}`;
      if (next !== size) setTurn((now) => now + 1);
      size = next;
    });
    sizes.observe(element);
    return () => sizes.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = scene.current;
    if (!element) return;
    const wide = linked && spreads(element, layout);
    const out = wide ? spreadOut(cameras, element.clientWidth, textSize()) : null;
    element.toggleAttribute("data-spread", wide);
    element.toggleAttribute("data-own-row", out?.own ?? false);
    setSpread(wide);
    if (out || !shares(layout)) {
      apply(element, out ?? NOTHING);
      setInline(false);
      return;
    }
    const place = `${key} ${cameras} ${wanted} ${layout} ${rail} ${element.clientWidth}x${element.clientHeight}`;
    let room = known.get(place);
    if (!room) {
      const column = layout === "side" ? element.clientWidth - (element.querySelector<HTMLElement>(".timeline")?.offsetWidth ?? 0) : element.clientWidth / 2;
      const list = element.querySelector(".timeline-scroll");
      const scrolled = list?.scrollTop ?? 0;
      room = shareOut({
        cameras,
        glance: wanted,
        width: column,
        text: textSize(),
        left: (next) => {
          apply(element, { ...next, inline: false, glance: "none" });
          return leftIn(element, layout);
        },
      });
      known.set(place, room);
      apply(element, room);
      if (list) list.scrollTop = scrolled;
    }
    apply(element, room);
    setInline(element.hasAttribute("data-inline"));
  }, [key, cameras, linked, wanted, layout, rail, turn]);

  return { scene, inline: inline && shares(layout), spread };
}
