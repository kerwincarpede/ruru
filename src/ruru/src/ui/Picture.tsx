import "./ui.css";
import { useState, type ReactNode } from "react";
import Icon from "./Icon";

interface PictureProps {
  src: string | null;
  alt?: string;
  fit?: "fill" | "whole";
  eager?: boolean;
  className?: string;
  children?: ReactNode;
}

function Drawn({ src, alt, eager }: { src: string; alt: string; eager: boolean }) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  if (state === "failed") return <Icon name="no-picture" />;
  return (
    <img
      ref={(image) => {
        if (image?.complete && image.naturalWidth > 0) setState("loaded");
      }}
      className={state === "loaded" ? "is-loaded" : undefined}
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      draggable={false}
      onLoad={() => setState("loaded")}
      onError={() => setState("failed")}
    />
  );
}

export default function Picture({ src, alt = "", fit = "fill", eager = false, className = "", children }: PictureProps) {
  return (
    <span className={["picture", fit === "whole" && "is-whole", className].filter(Boolean).join(" ")}>
      {src ? <Drawn key={src} src={src} alt={alt} eager={eager} /> : <Icon name="no-picture" />}
      {children}
    </span>
  );
}

export function PictureLabel({ side = "left", children }: { side?: "left" | "right"; children: ReactNode }) {
  return <span className={`picture-label is-${side}`}>{children}</span>;
}
