import type { IncidentItem } from "../app/api";
import { waits } from "./incidentData";
import { dateValue, midnight } from "./times";

export const DAY = 24 * 60 * 60;
/** How wide a picture over the band is, in pixels, and the least between two. */
export const CARD = 148;
const APART = 12;

const HEAT = { high: 3, medium: 2, low: 1, none: 0 };
/** The one the AI could not judge comes first, since nobody knows yet. */
const heat = (item: IncidentItem) => (item.threat ? HEAT[item.threat] : 4);

/** The incidents of the last 24 hours, oldest first. */
export function lastDay(items: IncidentItem[], now: number): IncidentItem[] {
  return items.filter((item) => (item.ended ?? now) > now - DAY).sort((a, b) => a.started - b.started);
}

/** Where a picture hangs over the band, and the moment it belongs to. */
export interface Card {
  item: IncidentItem;
  /** Its left edge and its moment, in pixels. */
  left: number;
  at: number;
}

/** The pictures over a band `width` pixels wide: the ones that matter most, moved apart where they would touch. */
export function cards(items: IncidentItem[], width: number, x: (at: number) => number): Card[] {
  const room = Math.floor(width / (CARD + APART));
  const chosen = new Set([...items].sort((a, b) => Number(waits(b)) - Number(waits(a)) || heat(b) - heat(a)).slice(0, room));
  const hung = items.filter((item) => chosen.has(item)).map((item) => ({ item, at: x(item.started), left: x(item.started) - CARD / 2 }));
  // Each push moves both a little, so a crowd spreads around its middle.
  for (let round = 0; round < 60; round += 1) {
    for (let index = 1; index < hung.length; index += 1) {
      const over = hung[index - 1].left + CARD + APART - hung[index].left;
      if (over <= 0.5) continue;
      hung[index - 1].left = Math.max(0, hung[index - 1].left - over / 2);
      hung[index].left += over / 2;
    }
  }
  // Then none leaves either end.
  let least = 0;
  for (const card of hung) {
    card.left = Math.max(card.left, least);
    least = card.left + CARD + APART;
  }
  let most = width - CARD;
  for (const card of [...hung].reverse()) {
    card.left = Math.min(card.left, most);
    most = card.left - CARD - APART;
  }
  return hung;
}

/** One day of the week chart. */
export interface DayRow {
  /** Midnight, and the date as a date field has it. */
  from: number;
  to: number;
  date: string;
  items: IncidentItem[];
}

/** The seven days that end `back` weeks ago, newest first. */
export function week(items: IncidentItem[], back: number, now: number): DayRow[] {
  return Array.from({ length: 7 }, (_, index) => {
    const from = midnight(now, -index - back * 7);
    const to = midnight(now, 1 - index - back * 7);
    return { from, to, date: dateValue(from), items: items.filter((item) => item.started < to && (item.ended ?? now) >= from) };
  });
}

/** How many weeks there are incidents for. */
export function weeks(items: IncidentItem[], now: number): number {
  const oldest = Math.min(now, ...items.map((item) => item.started));
  return Math.floor(Math.round((midnight(now) - midnight(oldest)) / DAY) / 7) + 1;
}
