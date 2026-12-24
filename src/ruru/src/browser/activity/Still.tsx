import { useState } from "react";
import Icon from "../../ui/Icon";

const NEAR = 0.13;
const WIDE = 16 / 9;

export default function Still({ src, alt }: { src: string | null; alt: string }) {
  const [whole, setWhole] = useState(false);
  const [lost, setLost] = useState<string | null>(null);
  if (!src || lost === src) return <Icon name="no-picture" />;
  return (
    <img
      className={whole ? "is-whole" : undefined}
      src={src}
      alt={alt}
      decoding="async"
      draggable={false}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setWhole(naturalHeight > 0 && Math.abs(naturalWidth / naturalHeight / WIDE - 1) >= NEAR)}
      onError={() => setLost(src)}
    />
  );
}
