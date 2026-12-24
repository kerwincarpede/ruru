import "./notice.css";
import { useId, type ReactNode } from "react";
import Owl, { type OwlMood } from "../app/Owl";

interface WallNoticeProps {
  mood: OwlMood;
  look?: number;
  owlKey?: number;
  title: string;
  overlay?: boolean;
  children?: ReactNode;
}

export default function WallNotice({ mood, look, owlKey, title, overlay = false, children }: WallNoticeProps) {
  const titleId = useId();
  return (
    <section className={`wall-notice${overlay ? " is-overlay" : ""}`} role="status" aria-labelledby={titleId}>
      <Owl key={owlKey} mood={mood} look={look} className="wall-notice-owl on-wall" />
      <h2 id={titleId}>{title}</h2>
      {children}
    </section>
  );
}
