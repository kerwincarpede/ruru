import { addressOf } from "../incidents/pictures";
import type { Lane } from "./lanes";
import type { Pulse, Tone } from "./model";
import { pointAt, type Path } from "./paths";
import { atEdge, within, type Glow, type Scene } from "./scene";
import { clamp } from "./time";

export type Colours = Record<Tone, string>;

export interface Look {
  play: number;
  wall: number;
  chosen: ReadonlySet<number> | null;
}

export interface Brush {
  show: (scene: Scene) => void;
  draw: (look: Look) => void;
}

const DENSEST = 2;
const HALO = 128;
const TUBE = 3.5;
const RING = 2;
const TAIL = 6;
const DOTS = 58;

const PROPERTIES: Record<Tone, string> = { accent: "--accent", alarm: "--red-line", ai: "--activity-ai", fine: "--green-text", plain: "--pale" };

function coloursOf(element: Element): Colours {
  const style = getComputedStyle(element);
  return Object.fromEntries(Object.entries(PROPERTIES).map(([tone, name]) => [tone, style.getPropertyValue(name).trim() || "#fff"])) as Colours;
}

const passed = (times: number[], play: number) => times.reduce((count, at) => count + Number(at <= play), 0);
const eased = (part: number) => (part < 0.5 ? 2 * part * part : 1 - 2 * (1 - part) * (1 - part));

export function cutAt(cuts: number[], play: number): number {
  let low = 0;
  let high = cuts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cuts[middle] <= play + 1e-6) low = middle + 1;
    else high = middle;
  }
  return low;
}

function trace(context: CanvasRenderingContext2D, path: Path, hidden = 0): void {
  const from = hidden * path.length;
  context.beginPath();
  context.moveTo(...pointAt(path, hidden));
  path.points.forEach((point, index) => {
    if (path.ends[index] > from) context.lineTo(...point);
  });
}

function stroke(context: CanvasRenderingContext2D, colour: string, alpha: number, width: number): void {
  context.globalAlpha = alpha;
  context.strokeStyle = colour;
  context.lineWidth = width;
  context.stroke();
}

function halo(colour: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = HALO;
  canvas.height = HALO;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const middle = HALO / 2;
  const light = context.createRadialGradient(middle, middle, 0, middle, middle, middle);
  for (const [stop, alpha] of [[0, 0.9], [0.25, 0.38], [0.6, 0.09], [1, 0]]) light.addColorStop(stop, `rgb(0 0 0 / ${alpha})`);
  context.fillStyle = light;
  context.fillRect(0, 0, HALO, HALO);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = colour;
  context.fillRect(0, 0, HALO, HALO);
  return canvas;
}

export function paint(context: CanvasRenderingContext2D, scene: Scene, colours: Colours, halos: (tone: Tone) => HTMLCanvasElement, { play, chosen }: Look): void {
  const now = play + 1e-6;
  const edge = atEdge(scene, play);
  context.clearRect(0, 0, scene.width, scene.height);
  for (const { lit, busy, open, tone, box, r, x, y } of scene.glows) {
    if (passed(lit, now) === 0) continue;
    const high = r * 2.1;
    const wide = box ? box.w * 0.78 : high;
    context.globalAlpha = within(busy, now) || (edge && open) ? 0.37 : 0.13;
    context.drawImage(halos(tone), x - wide, y - high, wide * 2, high * 2);
  }
  for (const { x, from, to } of scene.ticks) {
    context.beginPath();
    context.moveTo(x, from);
    context.lineTo(x, to);
    stroke(context, "#fff", 0.1, 1);
  }
  context.lineCap = "round";
  context.lineJoin = "round";
  const cited = scene.cited.findLast((one) => one.play <= now)?.keys;
  for (const { link, path, faint } of scene.links) {
    const colour = colours[link.tone];
    const lit = passed(link.lit, now);
    const dash = link.dashed ? (link.style === "still" ? [2, 6] : [3, 6]) : [];
    trace(context, path, path.hidden);
    context.setLineDash(dash);
    if (link.style === "heat") {
      const dim = (chosen && !link.incidents.some((incident) => chosen.has(incident)) ? 0.18 : 1) * (faint ? 0.35 : 1);
      stroke(context, "#fff", faint ? 0.06 : 0.13, 1.5);
      if (lit === 0) continue;
      const width = link.dashed ? 1.6 : 1.6 + Math.min(4.6, (lit - 1) * 0.95);
      if (!link.dashed) {
        const alpha = (0.06 + 0.022 * Math.min(6, lit)) * dim;
        stroke(context, colour, alpha, width + 7 + Math.min(12, lit * 2));
        stroke(context, colour, alpha, width + 4);
      }
      stroke(context, colour, Math.min(0.95, 0.45 + 0.1 * lit) * dim, width);
    } else if (link.style === "still") {
      const hot = cited?.has(link.key) ?? false;
      if (link.dashed) stroke(context, colour, hot ? 0.95 : 0.24, hot ? 2.2 : 1.4);
      else stroke(context, colour, 0.55, 1.75);
    } else {
      stroke(context, "#fff", 0.2, 1.6);
      if (lit === 0 || link.dashed) continue;
      const busy = within(link.busy, now) || (edge && link.open);
      const width = link.to === "hub" ? 2.5 : 1.75;
      stroke(context, colour, busy ? 0.2 : 0.1, width + 7);
      stroke(context, colour, busy ? 0.9 : 0.55, width);
    }
  }
  context.setLineDash([]);
  for (const lane of scene.lanes) paintLane(context, lane, colours, now, edge);
  context.globalAlpha = 1;
}

function paintLane(context: CanvasRenderingContext2D, lane: Lane, colours: Colours, now: number, edge: boolean): void {
  const { track, wire, from, to, x } = lane;
  const line = (end: number) => {
    context.beginPath();
    context.moveTo(from, wire);
    context.lineTo(end, wire);
  };
  line(to);
  stroke(context, "#fff", 0.24, 1.6);
  if (track.lit.length > 0 && now >= track.end) {
    line(x(track.end));
    stroke(context, colours.accent, 0.5, 1.6);
  }
  for (const seen of track.seen) {
    const start = x(seen.from);
    const width = Math.max(x(seen.to), start + 5) - start;
    context.beginPath();
    context.roundRect(start, wire - TUBE, width, TUBE * 2, TUBE);
    context.globalAlpha = 0.34;
    context.fillStyle = colours.plain;
    context.fill();
    if (now < seen.to || (seen.open && edge)) continue;
    stroke(context, colours.accent, 0.16, 5);
    context.globalAlpha = 0.8;
    context.fillStyle = colours.accent;
    context.fill();
  }
  for (const { shot, box, mark, below, shown } of lane.shots) {
    if (!shown) continue;
    const on = now >= shot.play;
    const way = below ? 1 : -1;
    context.beginPath();
    context.moveTo(mark, wire + way * TUBE);
    context.lineTo(mark, below ? box.y : box.y + box.h);
    if (on) stroke(context, colours.accent, 0.9, 1.6);
    else stroke(context, "#fff", 0.34, 1.6);
    context.beginPath();
    context.arc(mark, wire, 2, 0, 7);
    context.globalAlpha = on ? 1 : 0.6;
    context.fillStyle = "#fff";
    context.fill();
  }
}

interface Mover {
  element: HTMLElement;
  alpha: number;
}

export function createMovers(holder: HTMLElement) {
  const pools = new Map<string, { used: number; before: number; movers: Mover[] }>();
  return {
    put: (kind: string, x: number, y: number, more: string, alpha: number, dress?: (style: CSSStyleDeclaration) => void) => {
      const pool = pools.get(kind) ?? { used: 0, before: 0, movers: [] };
      pools.set(kind, pool);
      let mover = pool.movers[pool.used];
      pool.used += 1;
      if (!mover) {
        const element = document.createElement("i");
        const [shape, tone] = kind.split(" ");
        element.className = `activity-${shape}`;
        if (tone) element.dataset.tone = tone;
        dress?.(element.style);
        holder.append(element);
        mover = { element, alpha: -1 };
        pool.movers.push(mover);
      }
      mover.element.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)${more}`;
      if (mover.alpha === 0) mover.element.style.display = "";
      if (Math.abs(mover.alpha - alpha) > 0.004) mover.element.style.opacity = alpha.toFixed(3);
      mover.alpha = Math.max(alpha, 0.001);
    },
    settle: () => {
      for (const pool of pools.values()) {
        for (let index = pool.used; index < pool.before; index += 1) {
          pool.movers[index].alpha = 0;
          pool.movers[index].element.style.display = "none";
        }
        pool.before = pool.used;
        pool.used = 0;
      }
    },
    clear: () => {
      pools.clear();
      holder.replaceChildren();
    },
  };
}

type Movers = ReturnType<typeof createMovers>;

function movePulse({ put }: Movers, path: Path, tone: Tone, { at, travel, face }: Pulse, play: number): void {
  const part = (play - (at - travel)) / travel;
  if (part <= 0 || part >= 1.4) return;
  const head = part < 1 ? eased(part) : 1;
  const fade = part < 1 ? 1 : 1 - (part - 1) / 0.4;
  const tail = Math.min(0.6, 110 / path.length) * fade;
  for (let index = 0; index < TAIL; index += 1) {
    const from = Math.max(0, head - tail * (1 - index / TAIL));
    const to = head - tail * (1 - (index + 1) / TAIL);
    if (to <= from) continue;
    const [x1, y1] = pointAt(path, from);
    const [x2, y2] = pointAt(path, to);
    const long = Math.hypot(x2 - x1, y2 - y1);
    const weight = (index + 1) / TAIL;
    if (long > 0.5) put(`spark ${tone}`, x1, y1, ` rotate(${Math.atan2(y2 - y1, x2 - x1).toFixed(3)}rad) scale(${(long / 20).toFixed(3)},${(0.35 + weight * 0.65).toFixed(2)})`, weight * weight * 0.95 * fade);
  }
  const [x, y] = pointAt(path, head);
  put(`glow ${tone}`, x, y, ` scale(${((face ? 0.7 : 0.53) * fade).toFixed(3)})`, fade);
  if (face) put(`face ${tone} ${face}`, x, y, ` scale(${(part < 1 ? Math.min(1, 0.4 + part * 2.4) : fade).toFixed(3)})`, fade, (style) => (style.backgroundImage = `url("${addressOf(face)}")`));
  else put("bead", x, y, "", fade);
}

function moveGlow({ put }: Movers, { key, x, y, r, box, tone, lit }: Glow, play: number): void {
  const last = lit.findLast((at) => at <= play);
  if (last === undefined || play - last > RING) return;
  const since = play - last;
  const high = r * 2.1;
  const wide = box ? box.w * 0.78 : high;
  put(`glow ${tone}`, x, y, ` scale(${(wide / 64).toFixed(2)},${(high / 64).toFixed(2)})`, 0.6 * Math.exp(-since * 1.5) * (1 - since / RING));
  if (since >= 0.75) return;
  const part = since / 0.75;
  const grown = 1 - (1 - part) * (1 - part);
  const alpha = (1 - part) * 0.75;
  if (!box) return put(`ring ${tone}`, x, y, ` scale(${((r + 3 + grown * 24) / 32).toFixed(3)})`, alpha);
  const out = 3 + grown * 6;
  put(`frame ${tone} ${key}`, x, y, ` scale(${(1 + (out * 2) / box.w).toFixed(4)},${(1 + (out * 2) / box.h).toFixed(4)})`, alpha, (style) => {
    style.width = `${box.w}px`;
    style.height = `${box.h}px`;
    style.margin = `${-box.h / 2}px 0 0 ${-box.w / 2}px`;
  });
}

function moveLane({ put }: Movers, { track, wire, from, to, x }: Lane, play: number, edge: boolean, wall: number): void {
  if (track.lit.length === 0 || play < track.lit[0] || (play > track.end && !(edge && track.open))) return;
  const length = to - from;
  put(`line accent ${track.key}`, from, wire, ` scaleX(${clamp((x(Math.min(play, track.end)) - from) / length, 0, 1).toFixed(4)})`, 0.55, (style) => (style.width = `${length}px`));
  let on = false;
  track.seen.forEach((seen, index) => {
    if (play < seen.from || (play >= seen.to && !seen.open)) return;
    on = true;
    const start = x(seen.from);
    const width = Math.max(x(seen.to), start + 5) - start;
    put(`tube accent ${track.key} ${index}`, start, wire, ` scaleX(${(clamp(x(play) - start, 4, width) / width).toFixed(4)})`, 1, (style) => (style.width = `${width}px`));
  });
  if (!on) return;
  put("glow accent", x(play), wire, ` scale(${(edge ? 0.34 + 0.08 * Math.sin(wall / 400) : 0.36).toFixed(3)})`, 1);
  put("bead", x(play), wire, " scale(1.25)", 1);
}

export function move(movers: Movers, scene: Scene, { play, wall, chosen }: Look): void {
  const edge = atEdge(scene, play);
  for (const glow of scene.glows) moveGlow(movers, glow, play);
  for (const lane of scene.lanes) moveLane(movers, lane, play, edge, wall);
  for (const { link, path } of scene.links) {
    if (chosen && link.incidents.length > 0 && !link.incidents.some((incident) => chosen.has(incident))) continue;
    if (link.lit.length > 0 && play >= link.lit[0] && (within(link.busy, play) || (edge && link.open && link.style === "flow"))) {
      const gap = Math.max(34, path.length / 9);
      for (let at = ((play + (edge ? wall / 1000 : 0)) * DOTS) % gap; at < path.length; at += gap) movers.put("dot", ...pointAt(path, at / path.length), "", 0.75);
    }
    for (const pulse of link.pulses) movePulse(movers, path, link.tone, pulse, play);
  }
  movers.settle();
}

export function createBrush(canvas: HTMLCanvasElement, holder: HTMLElement, still: boolean): Brush {
  const context = canvas.getContext("2d");
  const colours = coloursOf(canvas);
  const halos = new Map<Tone, HTMLCanvasElement>();
  const movers = createMovers(holder);
  let scene: Scene | null = null;
  let painted = "";
  const haloOf = (tone: Tone) => {
    const known = halos.get(tone) ?? halo(colours[tone]);
    halos.set(tone, known);
    return known;
  };
  return {
    show: (next) => {
      if (scene?.plan !== next.plan) movers.clear();
      painted = "";
      const same = scene?.width === next.width && scene.height === next.height;
      scene = next;
      if (same) return;
      const density = Math.min(DENSEST, window.devicePixelRatio || 1);
      canvas.width = Math.round(next.width * density);
      canvas.height = Math.round(next.height * density);
      canvas.style.width = `${next.width}px`;
      canvas.style.height = `${next.height}px`;
      context?.setTransform(density, 0, 0, density, 0, 0);
    },
    draw: (look) => {
      if (!scene) return;
      const key = [cutAt(scene.cuts, look.play), atEdge(scene, look.play), [...(look.chosen ?? [])].join()].join("|");
      if (context && key !== painted) paint(context, scene, colours, haloOf, look);
      painted = key;
      if (!still) move(movers, scene, look);
    },
  };
}
