import { useEffect, useRef, useState } from "react";

export function useLarger() {
  const root = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const look = () => setFull(document.fullscreenElement?.contains(root.current) ?? false);
    look();
    document.addEventListener("fullscreenchange", look);
    return () => document.removeEventListener("fullscreenchange", look);
  }, []);
  const larger = full || over;
  const toggle = () => {
    if (larger) {
      setOver(false);
      if (full) void document.exitFullscreen();
    } else if (root.current?.requestFullscreen) root.current.requestFullscreen().catch(() => setOver(true));
    else setOver(true);
  };
  return { root, larger, over, toggle };
}
