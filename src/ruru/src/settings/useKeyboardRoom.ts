import { useEffect } from "react";

const LEAST = 120;
const TIGHT = 300;

export function useKeyboardRoom(): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const { classList, style } = document.documentElement;
    const fit = () => {
      const covered = window.innerHeight - view.height * view.scale;
      const typing = Math.abs(view.scale - 1) < 0.05 && covered > LEAST;
      const appeared = typing && !classList.contains("has-keyboard");
      classList.toggle("has-keyboard", typing);
      classList.toggle("is-tight", typing && view.height < TIGHT);
      if (typing) {
        style.setProperty("--visible-top", `${view.offsetTop}px`);
        style.setProperty("--visible-height", `${view.height}px`);
      }
      if (appeared && document.activeElement?.closest(".settings-box, .question")) document.activeElement.scrollIntoView({ block: "center" });
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      classList.remove("has-keyboard", "is-tight");
      style.removeProperty("--visible-top");
      style.removeProperty("--visible-height");
    };
  }, []);
}
