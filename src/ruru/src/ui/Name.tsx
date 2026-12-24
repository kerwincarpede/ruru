import "./ui.css";
import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { fitWords, Names, whole, type Words } from "./names";

const fits = new Map<string, string | null>();
const MOST = 4000;
const LEAST = 0.1;
let among: ReadonlySet<string> | null = null;

const watched = new Map<Element, Set<() => void>>();
let watcher: ResizeObserver | null = null;

function watch(element: Element, refit: () => void): () => void {
  const here = watched.get(element) ?? new Set();
  watched.set(element, here.add(refit));
  if (typeof ResizeObserver !== "undefined") {
    watcher ??= new ResizeObserver((entries) => {
      for (const { target } of entries) for (const fit of watched.get(target) ?? []) fit();
    });
    watcher.observe(element);
  }
  return () => {
    here.delete(refit);
    if (here.size > 0) return;
    watched.delete(element);
    watcher?.unobserve(element);
  };
}

document.fonts?.ready.then(() => {
  fits.clear();
  for (const here of watched.values()) for (const refit of here) refit();
});

const text = document.createRange();

function measured(element: HTMLElement, words: Words, others: ReadonlySet<string>): string | null {
  const all = whole(words);
  element.classList.remove("is-whole");
  if (element.textContent !== all) element.textContent = all;
  if (!element.clientWidth) return all;
  if (among !== others) fits.clear();
  among = others;
  const { width, fontSize, fontWeight, fontFamily, letterSpacing, lineHeight, maxHeight } = getComputedStyle(element);
  const key = [all, width, fontSize, fontWeight, fontFamily, letterSpacing, lineHeight, maxHeight].join("|");
  const known = fits.get(key);
  if (known !== undefined) return known;
  const most = parseFloat(maxHeight);
  element.style.maxHeight = "none";
  element.classList.add("is-measured");
  const found = fitWords(words, others, (shown) => {
    element.textContent = shown;
    text.selectNodeContents(element);
    return !(element.offsetHeight > most) && text.getBoundingClientRect().width <= element.getBoundingClientRect().width + LEAST;
  });
  element.classList.remove("is-measured");
  element.style.maxHeight = "";
  if (fits.size > MOST) fits.clear();
  fits.set(key, found);
  return found;
}

interface NameProps {
  children: string | Words;
  oneLine?: boolean;
  within?: string;
  className?: string;
}

export default function Name({ children, oneLine = false, within, className = "" }: NameProps) {
  const others = useContext(Names);
  const box = useRef<HTMLSpanElement>(null);
  const words = typeof children === "string" ? { names: [children] } : children;
  const all = whole(words);
  const key = JSON.stringify(words);
  const [cut, setCut] = useState(false);
  const fit = useCallback(() => {
    const element = box.current;
    if (!element) return;
    const text = measured(element, JSON.parse(key) as Words, others);
    if (text === null) element.classList.add("is-whole");
    const wanted = text ?? all;
    if (element.textContent !== wanted) element.textContent = wanted;
    setCut(wanted !== all);
  }, [key, all, others]);
  useLayoutEffect(() => {
    fit();
    const around = within ? box.current?.closest(within) : box.current?.parentElement;
    return around ? watch(around, fit) : undefined;
  }, [fit, within]);
  return (
    <>
      <span ref={box} className={["name", oneLine && "is-one-line", className].filter(Boolean).join(" ")} title={all} aria-hidden={cut || undefined} />
      {cut && <span className="visually-hidden">{all}</span>}
    </>
  );
}
