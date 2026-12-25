import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { openPath, replacePath } from "./history";

interface PageLinkProps {
  to: string;
  className?: string;
  current?: "page" | "true";
  incident?: string;
  extra?: boolean;
  instead?: boolean;
  stay?: boolean;
  title?: string;
  style?: CSSProperties;
  label?: string;
  children?: ReactNode;
}

export default function PageLink({ to, className, current, incident, extra, instead, stay = false, title, style, label, children }: PageLinkProps) {
  const open = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (stay) return;
    if (instead) replacePath(to);
    else openPath(to);
  };
  return (
    <a
      href={to}
      className={className}
      style={style}
      title={title}
      aria-label={label}
      aria-current={current}
      aria-hidden={extra || undefined}
      tabIndex={extra ? -1 : undefined}
      data-incident={incident}
      onClick={open}
    >
      {children}
    </a>
  );
}
