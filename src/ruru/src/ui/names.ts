import { createContext } from "react";

export const Names = createContext<ReadonlySet<string>>(new Set());

export interface Words {
  before?: string;
  names: string[];
  after?: string;
}

const CUT = "…";
const AND = " and ";
const IN_A_WORD = /\S…|…\S/;

export function whole({ before = "", names, after = "" }: Words): string {
  return before + names.join(AND) + after;
}

const LEAST_KEPT = 0.7;

function betweenWords(name: string, length: number, only: (start: string, end: string) => boolean): string | null {
  const words = name.split(" ");
  let best: string | null = null;
  for (let head = 1; head < words.length - 1; head += 1) {
    for (let tail = head + 1; tail < words.length; tail += 1) {
      const start = words.slice(0, head).join(" ");
      const end = words.slice(tail).join(" ");
      const text = `${start} ${CUT} ${end}`;
      if (text.length <= length && text.length > (best?.length ?? 0) && only(start, end)) best = text;
    }
  }
  return best && best.length >= length * LEAST_KEPT ? best : null;
}

export function shorten(name: string, length: number, others: ReadonlySet<string>): string | null {
  const only = (start: string, end: string) => [...others].every((other) => other === name || !(other.startsWith(start) && other.endsWith(end)));
  const clean = betweenWords(name, length, only);
  if (clean) return clean;
  const middle = Math.ceil((length - 1) / 2);
  for (let away = 0; away < length; away += 1) {
    for (const head of away ? [middle - away, middle + away] : [middle]) {
      const tail = length - 1 - head;
      if (head < 2 || tail < 1) continue;
      const start = name.slice(0, head).trimEnd();
      const end = name.slice(-tail).trimStart();
      if (only(start, end)) return start + CUT + end;
    }
  }
  return null;
}

function cut({ before = "", names, after = "" }: Words, length: number, first: boolean, others: ReadonlySet<string>): string | null {
  const room = length - before.length - after.length;
  const within = (name: string, space: number, least: number) => {
    if (name.length <= space) return name;
    return space > least ? shorten(name, space, others) : null;
  };
  if (names.length === 1) {
    const name = room > 3 ? shorten(names[0], room, others) : null;
    return name && before + name + after;
  }
  if (first) {
    const name = within(names[0], room - 3, 5);
    return name && `${before}${name} +${names.length - 1}${after}`;
  }
  const each = Math.floor((room - AND.length * (names.length - 1)) / names.length);
  const parts = names.map((name) => within(name, each, 5));
  return parts.every((part) => part !== null) ? before + parts.join(AND) + after : null;
}

export function fitWords(words: Words, others: ReadonlySet<string>, fits: (text: string) => boolean): string | null {
  const all = whole(words);
  if (fits(all)) return all;
  const cuts: string[] = [];
  for (const first of words.names.length > 1 ? [false, true] : [false]) {
    let found: string | null = null;
    let low = 4;
    let high = all.length - 1;
    while (low <= high) {
      const length = (low + high) >> 1;
      const text = cut(words, length, first, others);
      if (text !== null && !fits(text)) high = length - 1;
      else {
        found = text ?? found;
        low = length + 1;
      }
    }
    if (found) cuts.push(found);
  }
  return cuts.find((text) => !IN_A_WORD.test(text)) ?? cuts[0] ?? null;
}
