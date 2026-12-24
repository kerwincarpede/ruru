import "./alone.css";
import type { ReactNode } from "react";
import Owl, { type OwlMood } from "../app/Owl";
import Button from "../ui/Button";

export function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <>
      <p role="alert">{text}</p>
      <div className="alone-ways">
        <Button kind="main" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </>
  );
}

interface LoneProps {
  mood: OwlMood;
  title?: string;
  leaving?: boolean;
  children?: ReactNode;
}

export default function Lone({ mood, title = "Ruru", leaving = false, children }: LoneProps) {
  return (
    <main className={leaving ? "alone is-leaving" : "alone"}>
      <Owl mood={mood} />
      <h1>{title}</h1>
      {children}
    </main>
  );
}
