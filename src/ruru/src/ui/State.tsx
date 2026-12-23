import "./ui.css";
import type { ReactNode } from "react";
import Owl, { type OwlMood } from "../app/Owl";

interface StateProps {
  mood?: OwlMood;
  title?: string;
  alert?: boolean;
  children?: ReactNode;
}

export default function State({ mood = "awake", title, alert = false, children }: StateProps) {
  return (
    <div className="state" role={alert ? "alert" : undefined}>
      <Owl mood={mood} />
      {title && <h2>{title}</h2>}
      {children}
    </div>
  );
}

export function Loading({ children = "Loading" }: { children?: string }) {
  return (
    <div className="state" role="status">
      <Owl mood="searching" />
      <p>{children}</p>
    </div>
  );
}
