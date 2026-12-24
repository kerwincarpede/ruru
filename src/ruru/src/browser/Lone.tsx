import "./alone.css";
import { useEffect, type ReactNode } from "react";
import Owl, { type OwlMood } from "../app/Owl";
import Button from "../ui/Button";

export const RETRY_MS = 5000;

interface ProblemProps {
  text: string;
  onRetry: () => void;
  quietly: () => void;
}

export function Problem({ text, onRetry, quietly }: ProblemProps) {
  useEffect(() => {
    const timer = setInterval(quietly, RETRY_MS);
    return () => clearInterval(timer);
  }, [quietly]);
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
