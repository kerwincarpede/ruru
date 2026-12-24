import "./alone.css";
import { useEffect, type ReactNode } from "react";
import Owl, { type OwlMood } from "../app/Owl";
import Button from "../ui/Button";

export const RETRY_MS = 5000;

export interface Failure {
  why: string;
}

interface ProblemProps {
  failure: Failure;
  onRetry: () => void;
  quietly: () => void;
}

export function Problem({ failure, onRetry, quietly }: ProblemProps) {
  useEffect(() => {
    const timer = setTimeout(quietly, RETRY_MS);
    return () => clearTimeout(timer);
  }, [failure, quietly]);
  return (
    <>
      <p role="alert">{failure.why}</p>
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
