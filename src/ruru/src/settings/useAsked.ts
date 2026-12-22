import { useState } from "react";
import { message } from "./securityText";

export type Asked<T> = { kind: "idle" } | { kind: "asking" } | { kind: "answered"; answer: T } | { kind: "failed"; message: string };

const IDLE = { kind: "idle" } as const;

export function useAsked<T>(...drafts: object[]) {
  const [last, setLast] = useState<{ drafts: object[]; asked: Asked<T> }>({ drafts, asked: IDLE });
  const current = (then: object[]) => then.length === drafts.length && then.every((draft, index) => draft === drafts[index]);
  const finish = (asked: Asked<T>) => setLast((now) => (current(now.drafts) ? { drafts, asked } : now));
  const ask = async (question: () => Promise<T>) => {
    setLast({ drafts, asked: { kind: "asking" } });
    try {
      finish({ kind: "answered", answer: await question() });
    } catch (error) {
      finish({ kind: "failed", message: message(error) });
    }
  };
  const asked: Asked<T> = current(last.drafts) ? last.asked : IDLE;
  return { asked, ask, clear: () => setLast({ drafts, asked: IDLE }) };
}
