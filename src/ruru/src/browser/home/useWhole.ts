import { useLayoutEffect, type RefObject } from "react";
import { useLayout } from "../layout";
import { cutRow, pictureHeight, type Span } from "./whole";

const FADE = 14;

function fit(page: HTMLElement): void {
  const part = (name: string) => page.querySelector<HTMLElement>(name);
  const [top, picture, ai, answer] = [part(".alarm-top"), part(".alarm-picture"), part(".alarm-ai"), part(".alarm-answer")];
  if (!top || !picture || !ai || !answer) return;
  const rows = [ai, ...page.querySelectorAll<HTMLElement>(".alarm-more li")];
  const start = page.getBoundingClientRect().top - page.scrollTop;
  const spanOf = (element: HTMLElement): Span => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top: top - start, bottom: bottom - start };
  };
  const bar = page.clientHeight - answer.offsetHeight;
  const edge = bar - FADE;
  picture.style.height = "";
  for (const row of rows) row.style.marginTop = "";
  top.classList.remove("is-tight");
  const natural = picture.offsetHeight;
  top.classList.toggle("is-tight", pictureHeight(natural, spanOf(ai), edge) + spanOf(ai).bottom - natural > edge);
  picture.style.height = `${pictureHeight(natural, spanOf(ai), edge)}px`;
  const cut = cutRow(rows.map(spanOf), edge, bar);
  if (cut) rows[cut.index].style.marginTop = `${cut.by + parseFloat(getComputedStyle(rows[cut.index]).marginTop)}px`;
}

function clear(page: HTMLElement): void {
  for (const element of page.querySelectorAll<HTMLElement>(".alarm-picture, .alarm-ai, .alarm-more li")) element.removeAttribute("style");
}

export function useWhole(page: RefObject<HTMLElement | null>): void {
  const phone = useLayout().layout === "phone";
  useLayoutEffect(() => {
    const element = page.current;
    if (!phone || !element || typeof ResizeObserver === "undefined") return;
    const again = () => fit(element);
    const watcher = new ResizeObserver(again);
    for (const part of [element, ...element.children]) watcher.observe(part);
    again();
    return () => {
      watcher.disconnect();
      clear(element);
    };
  }, [phone, page]);
}
