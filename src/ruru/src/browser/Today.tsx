import type { ReactNode } from "react";
import { useVisit } from "./history";
import { useKeptScroll } from "./useKeptScroll";

export default function Today({ children }: { children: ReactNode }) {
  const box = useKeptScroll<HTMLDivElement>(useVisit().beneath);
  return (
    <div ref={box} className="browser today">
      <div className="browser-main">{children}</div>
    </div>
  );
}
