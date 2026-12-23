import type { ReactNode } from "react";
import Owl, { type OwlMood } from "../app/Owl";
import Button from "../ui/Button";

export function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="browser-problem">
      <p className="test-failed" role="alert">
        {text}
      </p>
      <Button kind="main" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export default function Lone({ mood, title = "Ruru", children }: { mood: OwlMood; title?: string; children?: ReactNode }) {
  return (
    <main className="browser browser-alone">
      <Owl mood={mood} className="browser-owl" />
      <h1>{title}</h1>
      {children}
    </main>
  );
}
