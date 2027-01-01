import "./ui.css";
import { useLayoutEffect, useRef } from "react";
import { useMessage, type Shown } from "./message";

const PICTURES = ".activity-monitor, .stage, .home-focus-picture, .alarm-picture";
const LOWEST = 0.6;
const WIDEST = 0.72;
const EDGE = 10;

function pictureInView(): DOMRect | null {
  for (const picture of document.querySelectorAll(PICTURES)) {
    if (picture.closest("[inert]")) continue;
    const box = picture.getBoundingClientRect();
    if (box.width === 0 || box.top < 0 || box.top > window.innerHeight * LOWEST) continue;
    const covered = picture.querySelector(".stage-pill.is-now")?.getBoundingClientRect().bottom;
    return covered ? new DOMRect(box.x, covered, box.width, box.height) : box;
  }
  return null;
}

function put(message: HTMLElement, words: HTMLElement, { text, short }: Shown): void {
  const picture = pictureInView();
  message.classList.toggle("is-up", picture !== null);
  message.removeAttribute("style");
  words.textContent = text;
  if (!picture) return;
  const room = picture.width * WIDEST - EDGE;
  if (message.offsetWidth > room) words.textContent = short;
  if (message.offsetWidth > room) {
    message.classList.remove("is-up");
    words.textContent = text;
    return;
  }
  message.style.top = `${picture.top + EDGE}px`;
  message.style.right = `${document.documentElement.clientWidth - picture.right + EDGE}px`;
}

function Told({ shown }: { shown: Shown }) {
  const message = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const place = () => {
      if (message.current && words.current) put(message.current, words.current, shown);
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, { capture: true });
    };
  }, [shown]);
  return (
    <div ref={message} className={shown.action ? "message has-undo" : "message"}>
      <span ref={words} aria-hidden="true" />
      {shown.action && (
        <button type="button" onClick={shown.action.run}>
          {shown.action.label}
        </button>
      )}
    </div>
  );
}

export default function Message() {
  const { shown, covered } = useMessage();
  return (
    <>
      <p className="visually-hidden" role="status">
        {shown?.text}
      </p>
      {shown && !covered && <Told key={shown.id} shown={shown} />}
    </>
  );
}
