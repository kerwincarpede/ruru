import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLayout } from "../layout";
import type { Measure, Room } from "./room";

const FIRST = { width: 1200, height: 700 };
const ROOT = 16;

let pen: CanvasRenderingContext2D | null | undefined;
let family = "";

const measure: Measure = (text, size, weight) => {
  pen ??= document.createElement("canvas").getContext("2d");
  const scaled = size * rootScale();
  if (!pen) return text.length * scaled * 0.55;
  family ||= getComputedStyle(document.body).fontFamily;
  pen.font = `${weight} ${scaled}px ${family}`;
  return pen.measureText(text).width;
};

function rootScale(): number {
  return (parseFloat(getComputedStyle(document.documentElement).fontSize) || ROOT) / ROOT;
}

export function useRoom(): [RefObject<HTMLDivElement | null>, Room] {
  const { layout } = useLayout();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(FIRST);
  const [ready, setReady] = useState(0);
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width > 0 && height > 0) setSize((now) => (now.width === width && now.height === height ? now : { width, height }));
    };
    const observer = new ResizeObserver(fit);
    fit();
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let here = true;
    void document.fonts?.ready.then(() => here && setReady(1));
    return () => void (here = false);
  }, []);
  const room = useMemo<Room>(
    () => ({ ...size, layout, measure: ready ? (...given) => measure(...given) : measure, scale: rootScale() }),
    [size, layout, ready],
  );
  return [box, room];
}
