import "./ui.css";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDrag, type HandleProps } from "./useDrag";
import { useModal } from "./useModal";

export const SHEET_MS = 500;

interface SheetProps {
  label: string;
  open: boolean;
  peek?: boolean;
  onClose: () => void;
  className?: string;
  children: (handle: HandleProps) => ReactNode;
}

function Risen({ label, open, peek = false, onClose, className = "", children }: SheetProps) {
  const [up, setUp] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  useModal(onClose, open, sheet);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setUp(open));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const handle = useDrag({
    way: "down",
    onDrag: (by) => {
      sheet.current?.classList.toggle("is-dragged", by !== null);
      if (sheet.current) sheet.current.style.transform = by === null ? "" : `translateY(${by}px)`;
    },
    onDone: onClose,
  });
  return (
    <section
      ref={sheet}
      className={["sheet", up && open && "is-open", peek && "is-pulled", className].filter(Boolean).join(" ")}
      role="dialog"
      aria-modal={open || undefined}
      aria-label={label}
      inert={!open}
      tabIndex={-1}
    >
      {children(handle)}
    </section>
  );
}

export default function Sheet(props: SheetProps) {
  const open = props.open || props.peek === true;
  const [there, setThere] = useState(open);
  if (open && !there) setThere(true);
  useEffect(() => {
    if (open || !there) return;
    const timer = setTimeout(() => setThere(false), SHEET_MS);
    return () => clearTimeout(timer);
  }, [open, there]);
  return there ? <Risen {...props} /> : null;
}
