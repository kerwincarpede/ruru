export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export const WHOLE: View = { scale: 1, x: 0, y: 0 };
export const MOST = 6;
export const CLOSER = 2.5;

const FAR = 56;
const QUICK = 0.4;

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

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
  return { scale: view.scale, x: within(view.x, -across, across), y: within(view.y, -down, down) };
}

export function zoomed(view: View, by: number, at: { x: number; y: number }, box: Size, picture: Size): View {
  const scale = within(view.scale * by, 1, MOST);
  const part = scale / view.scale;
  return kept({ scale, x: at.x - (at.x - view.x) * part, y: at.y - (at.y - view.y) * part }, box, picture);
}

export function turned(moved: number, ms: number, width: number): -1 | 0 | 1 {
  const enough = Math.abs(moved) > Math.min(FAR, width / 4) || (Math.abs(moved) > 24 && Math.abs(moved) / Math.max(1, ms) > QUICK);
  if (!enough) return 0;
  return moved < 0 ? 1 : -1;
}
