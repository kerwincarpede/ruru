import "./ui.css";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ButtonKind } from "./buttonClass";
import { IconButton } from "./Button";
import Icon, { type IconName } from "./Icon";
import { useCoverMessage } from "./message";

const EDGE = 8;
const GAP = 6;

export interface MenuItem {
  label: string;
  icon: IconName;
  danger?: boolean;
  onSelect: () => void;
}

interface MenuProps {
  label: string;
  items: MenuItem[];
  icon?: IconName;
  kind?: ButtonKind;
  className?: string;
  children?: ReactNode;
}

function List({ id, items, from, onClose }: { id: string; items: MenuItem[]; from: HTMLElement; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useCoverMessage();
  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu) return;
    const button = from.getBoundingClientRect();
    const left = Math.min(Math.max(button.right - menu.offsetWidth, EDGE), window.innerWidth - menu.offsetWidth - EDGE);
    const below = button.bottom + GAP + menu.offsetHeight + EDGE <= window.innerHeight;
    menu.style.left = `${left}px`;
    menu.style.top = `${below ? button.bottom + GAP : Math.max(EDGE, button.top - GAP - menu.offsetHeight)}px`;
    menu.querySelector("button")?.focus({ preventScroll: true });
  }, [from]);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !from.contains(event.target)) onClose();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", onClose);
    };
  }, [from, onClose]);
  const onKey = (event: KeyboardEvent) => {
    const buttons = [...(box.current?.querySelectorAll("button") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.nativeEvent.stopImmediatePropagation();
      onClose();
      from.focus({ preventScroll: true });
    } else if (to !== undefined) {
      event.preventDefault();
      buttons[(to + buttons.length) % buttons.length].focus();
    }
  };
  return createPortal(
    <div ref={box} className="menu" id={id} role="menu" onKeyDownCapture={onKey}>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={item.danger ? "is-danger" : undefined}
          onClick={() => {
            onClose();
            from.focus({ preventScroll: true });
            item.onSelect();
          }}
        >
          <Icon name={item.icon} />
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

export default function Menu({ label, items, icon = "more", kind = "plain", className, children }: MenuProps) {
  const id = useId();
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const [close] = useState(() => () => setFrom(null));
  const button = {
    className,
    "aria-haspopup": "menu" as const,
    "aria-expanded": from !== null,
    "aria-controls": from ? id : undefined,
    onClick: (event: MouseEvent<HTMLButtonElement>) => setFrom(from ? null : event.currentTarget),
  };
  return (
    <>
      {children ? (
        <button type="button" aria-label={label} {...button}>
          {children}
        </button>
      ) : (
        <IconButton icon={icon} label={label} kind={kind} {...button} />
      )}
      {from && <List id={id} items={items} from={from} onClose={close} />}
    </>
  );
}
