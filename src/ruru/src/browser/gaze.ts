export interface Point {
  x: number;
  y: number;
}

const REACH = { x: 13, y: 9 };
const FAR = 160;

export function glance(eyes: Point, target: Point): Point {
  const x = target.x - eyes.x;
  const y = target.y - eyes.y;
  const far = Math.hypot(x, y) || 1;
  const part = Math.min(1, far / FAR);
  return { x: (x / far) * REACH.x * part, y: (y / far) * REACH.y * part };
}

const owls = () => document.querySelectorAll<SVGElement>(".browser .owl");

export const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function lookAt(target: Point | Element | null | undefined): void {
  for (const owl of owls()) {
    let to: Point = { x: 0, y: 0 };
    if (target) {
      const box = owl.getBoundingClientRect();
      const eyes = { x: box.x + box.width / 2, y: box.y + box.height * 0.55 };
      if (target instanceof Element) {
        const at = target.getBoundingClientRect();
        to = glance(eyes, { x: at.x + at.width / 2, y: at.y + at.height / 2 });
      } else to = glance(eyes, target);
    }
    owl.style.setProperty("--look-x", `${to.x.toFixed(1)}px`);
    owl.style.setProperty("--look-y", `${to.y.toFixed(1)}px`);
  }
}

export function gesture(yes: boolean): void {
  if (calm()) return;
  const moves = yes ? [0, 5, 0].map((y) => ({ transform: `translateY(${y}px)` })) : [0, -9, 9, -9, 9, 0].map((x) => ({ transform: `translateX(${x}px)` }));
  for (const owl of owls()) owl.animate?.(moves, { duration: 500, easing: "ease-in-out" });
}
