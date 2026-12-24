import { pictures as shared, type Pictures } from "./pictures";
import type { Size } from "./zoom";

const NEARLY = 0.17;
const HAZE = { width: 6, height: 4 };
const AMBIENT = { width: 32, height: 18 };

function paint(canvas: HTMLCanvasElement, image: ImageBitmap | HTMLCanvasElement, { width, height }: Size): void {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.getContext("2d")?.drawImage(image, 0, 0, width, height);
}

export interface Screen {
  show: (key: string | null) => void;
  fit: (box: Size) => void;
  size: () => Size;
  stop: () => void;
}

export function createScreen(root: HTMLElement, canvas: HTMLCanvasElement, ambient: HTMLCanvasElement, pictures: Pictures = shared): Screen {
  let wanted: string | null = null;
  let drawn: ImageBitmap | null = null;
  let picture: Size = { width: 16, height: 9 };
  let box: Size = { width: 16, height: 9 };
  let forget = () => {};
  const haze = document.createElement("canvas");

  const fill = () => root.toggleAttribute("data-filled", Math.abs(picture.width / picture.height / (box.width / box.height || 1) - 1) < NEARLY);

  const draw = () => {
    if (wanted === null) return;
    const { full, small } = pictures.seen(wanted);
    const best = full ?? small;
    root.toggleAttribute("data-waiting", best === null);
    if (!best || best === drawn) return;
    const same = canvas.dataset.shown === wanted;
    const alike = Math.abs(canvas.width / canvas.height / (best.width / best.height) - 1) < 0.01;
    const large = !full && alike && canvas.width > best.width;
    paint(canvas, best, large ? canvas : best);
    if (!same) {
      paint(haze, small ?? best, HAZE);
      paint(ambient, haze, AMBIENT);
    }
    drawn = best;
    picture = best;
    canvas.dataset.shown = wanted;
    canvas.dataset.sharp = full ? "true" : "false";
    fill();
  };

  return {
    show: (key) => {
      if (key === wanted) return;
      forget();
      wanted = key;
      drawn = null;
      canvas.dataset.wanted = key ?? "";
      if (key === null) return;
      forget = pictures.subscribe(key, draw);
      draw();
    },
    fit: (next) => {
      box = next;
      fill();
    },
    size: () => picture,
    stop: () => forget(),
  };
}
