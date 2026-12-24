import { useEffect, useRef, useState } from "react";
import Icon from "../../ui/Icon";
import { pictures } from "./pictures";

const NEAR = "240px";
const WIDE = 16 / 9;
const CLOSE = 0.13;

const watched = new Map<Element, (near: boolean) => void>();
let watcher: IntersectionObserver | null = null;

function watch(element: Element, tell: (near: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    tell(true);
    return () => {};
  }
  watcher ??= new IntersectionObserver((entries) => entries.forEach(({ target, isIntersecting }) => watched.get(target)?.(isIntersecting)), { rootMargin: NEAR });
  watched.set(element, tell);
  watcher.observe(element);
  return () => {
    watched.delete(element);
    watcher?.unobserve(element);
  };
}

interface StillProps {
  picture: string | null;
  large?: boolean;
}

export default function Still({ picture, large = false }: StillProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lost, setLost] = useState<string | null>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element || picture === null) return;
    let release = () => {};
    const draw = () => {
      const { full, small, failed } = pictures.seen(picture);
      const image = (large && full) || small;
      setLost(failed && !image ? picture : null);
      if (!image) return;
      const drawn = `${picture} ${image.width}`;
      if (element.dataset.shown === drawn) return;
      element.width = image.width;
      element.height = image.height;
      element.classList.toggle("is-whole", Math.abs(image.width / image.height / WIDE - 1) >= CLOSE);
      element.getContext("2d")?.drawImage(image, 0, 0);
      element.dataset.shown = drawn;
    };
    const stop = watch(element, (near) => {
      release();
      release = () => {};
      if (!near) {
        element.width = 0;
        delete element.dataset.shown;
        return;
      }
      const forget = pictures.subscribe(picture, draw);
      const drop = pictures.keep(picture, large);
      release = () => {
        forget();
        drop();
      };
      draw();
    });
    return () => {
      stop();
      release();
    };
  }, [picture, large]);
  const missing = picture === null || lost === picture;
  return (
    <>
      {missing && <Icon name="no-picture" />}
      {picture !== null && <canvas ref={canvas} width={0} height={0} aria-hidden="true" hidden={missing} />}
    </>
  );
}
