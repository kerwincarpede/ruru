import { useMemo, useState } from "react";

export interface Edits<T> {
  draft: T;
  from: T;
}

const inAnyOrder = (_key: string, value: unknown) => (Array.isArray(value) ? [...value].sort() : value);

export const same = (one: unknown, other: unknown) => JSON.stringify(one, inAnyOrder) === JSON.stringify(other, inAnyOrder);

export const unedited = <T>(saved: T): Edits<T> => ({ draft: saved, from: saved });

export function onto<T extends object>({ draft, from }: Edits<T>, saved: T): Edits<T> {
  const next = { draft: { ...draft }, from: { ...from } };
  for (const key of Object.keys(saved) as (keyof T)[]) {
    if (same(draft[key], from[key]) || same(draft[key], saved[key])) next.draft[key] = next.from[key] = saved[key];
  }
  return next;
}

export function useEdits<T extends object>(saved: T, place: (edits: Edits<T>, saved: T) => Edits<T> = onto) {
  const [edits, setEdits] = useState(() => unedited(saved));
  const now = useMemo(() => place(edits, saved), [place, edits, saved]);
  return {
    ...now,
    onto: (newest: T) => place(edits, newest),
    change: (next: Partial<T> | ((draft: T) => T)) =>
      setEdits((last) => {
        const { draft, from } = place(last, saved);
        return { draft: typeof next === "function" ? next(draft) : { ...draft, ...next }, from };
      }),
    settle: (sent: T) => setEdits((last) => place(last, sent)),
    discard: () => setEdits(unedited(saved)),
  };
}
