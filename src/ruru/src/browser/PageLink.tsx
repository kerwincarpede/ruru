import type { MouseEvent, ReactNode } from "react";
import { openPath } from "./address";

interface PageLinkProps {
  to: string;
  className?: string;
  /** The link is to the page, or the section, that is open. */
  current?: "page" | "true";
  children: ReactNode;
}

/** A link to another page of the app. A new tab or window still opens it afresh. */
export default function PageLink({ to, className, current, children }: PageLinkProps) {
  const open = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openPath(to);
  };
  return (
    <a href={to} className={className} aria-current={current} onClick={open}>
      {children}
    </a>
  );
}
