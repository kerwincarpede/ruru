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

const ONE_ENDED = 6;

const alone = (name: string, others: ReadonlySet<string>) => (start: string, end: string) => [...others].every((other) => other === name || !(other.startsWith(start) && other.endsWith(end)));

export function wordCuts(name: string, others: ReadonlySet<string>): string[] {
  const words = name.split(" ");
  const only = alone(name, others);
  const cuts: { text: string; worth: number; uneven: number }[] = [];
  for (let head = 1; head < words.length; head += 1) {
    for (let tail = 0; head + tail < words.length; tail += 1) {
      const start = words.slice(0, head).join(" ");
      const end = words.slice(words.length - tail).join(" ");
      if (!only(start, end)) continue;
      const text = [start, CUT, end].filter(Boolean).join(" ");
      cuts.push({ text, worth: text.length - (tail ? 0 : ONE_ENDED), uneven: Math.abs(head - tail) });
    }
  }
  return cuts.sort((a, b) => b.worth - a.worth || a.uneven - b.uneven).map(({ text }) => text);
}

export function shorten(name: string, length: number, others: ReadonlySet<string>): string | null {
  const between = wordCuts(name, others).find((text) => text.length <= length);
  if (between) return between;
  const only = alone(name, others);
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
  if (words.names.length === 1) {
    const { before = "", names, after = "" } = words;
    const between = wordCuts(names[0], others).find((text) => fits(before + text + after));
    if (between) return before + between + after;
  }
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
