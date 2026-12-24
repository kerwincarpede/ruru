import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

interface FoldProps {
  rows: ReactNode[];
  most: number;
  more: string;
  as?: "div" | "ul" | "ol";
  label?: string;
}

export default function Fold({ rows, most, more, as: List = "div", label }: FoldProps) {
  const [whole, setWhole] = useState(false);
  const opened = useRef(false);
  const list = useRef<HTMLElement>(null);
  const folded = !whole && rows.length > most + 1;
  useLayoutEffect(() => {
    if (!whole || !opened.current) return;
    opened.current = false;
    const first = list.current?.children[most];
    const target = first?.matches("button") ? first : (first?.querySelector("button") ?? first);
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches("button")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }, [whole, most]);
  return (
    <>
      <List ref={list as never} aria-label={label}>
        {folded ? rows.slice(0, most) : rows}
      </List>
      {folded && (
        <button
          type="button"
          className="details-more"
          onClick={() => {
            opened.current = true;
            setWhole(true);
          }}
        >
          {more}
        </button>
      )}
    </>
  );
}
