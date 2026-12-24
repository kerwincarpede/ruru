import { useLayoutEffect, useRef } from "react";
import { shortDay } from "./timeline";

export default function Day({ children }: { children: string }) {
  const box = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const heading = box.current;
    if (!heading) return;
    const fit = () => {
      heading.textContent = children;
      if (heading.scrollWidth > heading.clientWidth) heading.textContent = shortDay(children);
    };
    fit();
    void document.fonts?.ready.then(fit);
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(fit);
    sizes.observe(heading);
    return () => sizes.disconnect();
  }, [children]);
  return <h2 ref={box} />;
}
