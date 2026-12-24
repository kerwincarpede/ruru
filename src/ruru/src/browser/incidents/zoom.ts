import { between } from "./timeline";

export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Spot {
  x: number;
  y: number;
}

export const WHOLE: View = { scale: 1, x: 0, y: 0 };
export const MOST = 6;
export const CLOSER = 2.5;

export function fitted(box: Size, picture: Size): Size {
  const part = Math.min(box.width / (picture.width || 16), box.height / (picture.height || 9));
  return { width: (picture.width || 16) * part, height: (picture.height || 9) * part };
}

export function kept(view: View, box: Size, picture: Size): View {
  if (view.scale <= 1.01) return WHOLE;
  const size = fitted(box, picture);
  const room = (own: number, whole: number) => Math.max(0, (own * view.scale - whole) / 2);
  const across = room(size.width, box.width);
  const down = room(size.height, box.height);
  return { scale: view.scale, x: between(view.x, -across, across), y: between(view.y, -down, down) };
}

export function zoomed(view: View, by: number, at: Spot, box: Size, picture: Size): View {
  const scale = between(view.scale * by, 1, MOST);
  const part = scale / view.scale;
  return kept({ scale, x: at.x - (at.x - view.x) * part, y: at.y - (at.y - view.y) * part }, box, picture);
}
