import { useEffect, useRef, useState } from "react";
import Icon from "../../ui/Icon";
import { pictures } from "./pictures";

const NEAR = "240px";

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
}

export default function Still({ picture }: StillProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lost, setLost] = useState<string | null>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element || picture === null) return;
    let release = () => {};
    const draw = () => {
      const { small, failed } = pictures.seen(picture);
      setLost(failed && !small ? picture : null);
      if (!small || element.dataset.shown === picture) return;
      element.width = small.width;
      element.height = small.height;
      element.getContext("2d")?.drawImage(small, 0, 0);
      element.dataset.shown = picture;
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
      const drop = pictures.keep(picture);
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
  }, [picture]);
  const missing = picture === null || lost === picture;
  return (
    <>
      {missing && <Icon name="no-picture" />}
      {picture !== null && <canvas ref={canvas} width={0} height={0} aria-hidden="true" hidden={missing} />}
    </>
  );
}
