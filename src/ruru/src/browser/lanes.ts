import type { IncidentDetail, IncidentEvent, IncidentPicture } from "../app/api";
import { eventFor } from "./incidentData";
import { clock, exactClock } from "./times";

/** A stretch of an incident's time as the lanes draw it. */
export interface Stretch {
  from: number;
  to: number;
  /** Nothing happened, so it is drawn narrow whatever it lasted. */
  quiet: boolean;
  /** Where it starts, in pixels, and how wide it is. */
  x: number;
  width: number;
}

/** Between moments and pixels on an incident's lanes. */
export interface Scale {
  from: number;
  to: number;
  stretches: Stretch[];
  width: number;
  /** Pixels a second, outside the quiet stretches. */
  pace: number;
  /** The seconds that are drawn in full. */
  seconds: number;
  x: (at: number) => number;
  at: (x: number) => number;
}

/** What is left around things that happened, in seconds, when quiet time is folded. */
const MARGIN = 8;
/** How wide a folded stretch is, in pixels. */
export const FOLD = 58;
/** The narrowest picture worth drawing. Closer ones become marks. */
const NARROW = 13;
/** How wide **Now** is, in pixels. */
const NOW = 34;
/** The narrowest event that has room for its words. */
export const WORDS = 92;

export const clamp = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));

/** When `event` ends on the lanes: `end` for one that goes on, and at once for a request. */
export function untilOf(event: IncidentEvent, end: number): number {
  return event.until ?? (event.camera ? Math.max(event.at, end) : event.at);
}

/** From the first thing to the last. An open incident has room ahead, added in steps so that the lanes stay still. */
function extent(incident: IncidentDetail, now: number): { from: number; to: number } {
  const { started, ended, events, pictures } = incident;
  const starts = [...events, ...pictures].map(({ at }) => at);
  const from = Math.min(started, ...starts);
  if (ended === null) {
    const needed = now - from + MARGIN;
    const step = needed < 80 ? 20 : 60;
    return { from, to: from + Math.ceil(needed / step) * step };
  }
  return { from, to: Math.max(ended, from + 10, ...starts, ...events.map((event) => event.until ?? event.at)) };
}

/** The spells in which something happened, joined where less than `gap` seconds lie between them. */
function spells(incident: IncidentDetail, to: number): { spells: [number, number][]; gap: number } {
  const parts: [number, number][] = [
    ...incident.events.map((event): [number, number] => [event.at, untilOf(event, to)]),
    ...[...incident.pictures, ...incident.assessments].map(({ at }): [number, number] => [at, at]),
  ];
  parts.sort((a, b) => a[0] - b[0]);
  const busy = parts.reduce((sum, [start, end]) => sum + end - start, 0);
  const gap = clamp(busy * 0.3, 100, 600);
  const joined: [number, number][] = [];
  for (const [start, end] of parts) {
    const last = joined[joined.length - 1];
    if (last && start - last[1] < gap) last[1] = Math.max(last[1], end);
    else joined.push([start, end]);
  }
  return { spells: joined, gap };
}

/** The scale of `incident` over `width` pixels, with long quiet stretches narrow when `fold`. */
export function makeScale(incident: IncidentDetail, now: number, width: number, fold: boolean): Scale {
  const { from, to } = extent(incident, now);
  const parts: { from: number; to: number; quiet: boolean }[] = [];
  let at = from;
  if (fold) {
    const { spells: busy, gap } = spells(incident, to);
    for (const [start, end] of busy) {
      const begin = clamp(start - MARGIN, at, to);
      const stop = clamp(end + MARGIN, begin, to);
      const folded = begin - at > gap - 2.5 * MARGIN;
      if (folded) parts.push({ from: at, to: begin, quiet: true });
      parts.push({ from: folded ? begin : at, to: stop, quiet: false });
      at = stop;
    }
    if (to - at > gap) {
      parts.push({ from: at, to, quiet: true });
      at = to;
    }
  }
  if (at < to || parts.length === 0) {
    const last = parts[parts.length - 1];
    if (last) last.to = to;
    else parts.push({ from, to, quiet: false });
  }
  const seconds = Math.max(1, parts.reduce((sum, part) => sum + (part.quiet ? 0 : part.to - part.from), 0));
  const folds = parts.filter((part) => part.quiet).length;
  const pace = Math.max(0.02, (width - FOLD * folds) / seconds);
  let x = 0;
  const stretches = parts.map((part): Stretch => {
    const stretch = { ...part, x, width: part.quiet ? FOLD : (part.to - part.from) * pace };
    x += stretch.width;
    return stretch;
  });
  const last = stretches[stretches.length - 1];
  return {
    from,
    to,
    stretches,
    width: x,
    pace,
    seconds,
    x: (moment) => {
      const part = stretches.find((stretch) => moment <= stretch.to) ?? last;
      return part.x + clamp((moment - part.from) / (part.to - part.from || 1), 0, 1) * part.width;
    },
    at: (place) => {
      const part = stretches.find((stretch) => place <= stretch.x + stretch.width) ?? last;
      return part.from + clamp((place - part.x) / (part.width || 1), 0, 1) * (part.to - part.from);
    },
  };
}

/** Seconds between two times along the top. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14_400];

/** The times along the top of the lanes, with room for each. */
export function ticks(scale: Scale): { at: number; x: number; label: string }[] {
  const step = STEPS.find((seconds) => seconds * scale.pace >= 86) ?? STEPS[STEPS.length - 1];
  const room = step < 60 ? 66 : 48;
  const found = [];
  for (const stretch of scale.stretches) {
    if (stretch.quiet) continue;
    for (let at = Math.ceil(stretch.from / step) * step; at <= stretch.to; at += step) {
      const x = scale.x(at);
      if (x <= stretch.x + stretch.width - room) found.push({ at, x, label: step < 60 ? exactClock(at) : clock(at) });
    }
  }
  return found;
}

/** The event a picture belongs to: one on its own camera. */
export function eventOf(events: IncidentEvent[], picture: IncidentPicture): number | null {
  const index = eventFor(events, picture);
  return index !== null && events[index].camera === picture.camera ? index : null;
}

/** An event as its camera's lane draws it. */
export interface Bar {
  /** Its place among the incident's events. */
  index: number;
  event: IncidentEvent;
  /** Which line of the lane it is on, since events can happen at once. */
  line: number;
  x: number;
  width: number;
  /** Too short for its words, which go beside it when `words` is set. */
  thin: boolean;
  words: boolean;
  /** Where the words begin after a short one. */
  after: number;
  going: boolean;
}

/** A picture as its camera's lane draws it. */
export interface Shot {
  picture: IncidentPicture;
  line: number;
  x: number;
  width: number;
  /** Too close to the next to show, so a mark stands for it. */
  mark: boolean;
}

/** What is on the lane of `camera`. */
export function lane(incident: IncidentDetail, camera: string, scale: Scale, end: number): { lines: number; bars: Bar[]; shots: Shot[] } {
  const { events } = incident;
  const own = events.map((event, index) => ({ event, index })).filter(({ event }) => event.camera === camera);
  own.sort((a, b) => a.event.at - b.event.at);
  // Events at once on one camera get a line each.
  const ends: number[] = [];
  const lines = new Map<number, number>();
  for (const { event, index } of own) {
    let line = ends.findIndex((until) => until <= event.at);
    if (line < 0) line = ends.length;
    ends[line] = untilOf(event, end);
    lines.set(index, line);
  }
  const pictures = incident.pictures.filter((picture) => picture.camera === camera);
  const belongs = pictures.map((picture) => eventOf(events, picture));
  const folds = scale.stretches.filter((stretch) => stretch.quiet);
  const bars = own.map(({ event, index }, place): Bar => {
    const x = scale.x(event.at);
    const width = Math.max(5, scale.x(untilOf(event, end)) - x);
    const line = lines.get(index) ?? 0;
    const next = own.slice(place + 1).find((other) => lines.get(other.index) === line);
    const limit = Math.min(next ? scale.x(next.event.at) : Infinity, scale.width, ...folds.filter((fold) => fold.x >= x).map((fold) => fold.x));
    const thin = width < WORDS;
    const last = pictures[belongs.lastIndexOf(index)];
    const going = event.until === null && incident.ended === null;
    // One that goes on ends at **Now**, which stands where its words would.
    const after = thin && last ? Math.max(width + (going ? NOW : 0), scale.x(last.at) + 21 - x) : width + (thin && going ? NOW : 0);
    return { index, event, line, x, width, thin, words: !thin || limit - x - after >= 108, after, going };
  });
  const shots = pictures.map((picture, place): Shot => {
    const x = scale.x(picture.at);
    const event = belongs[place];
    const next = place + 1 < pictures.length ? scale.x(pictures[place + 1].at) : Infinity;
    const stop = event !== null && events[event].at <= picture.at ? Math.max(scale.x(untilOf(events[event], end)), x + 20) : Infinity;
    const width = Math.min(76, next - x - 1, stop - x - 1);
    const mark = width < NARROW;
    return { picture, line: (event !== null && lines.get(event)) || 0, x, width: mark ? 2 : width, mark };
  });
  return { lines: Math.max(1, ends.length), bars, shots };
}

/** A place **Previous** and **Next** stop at. */
export type Stop = { at: number; picture: string } | { at: number; event: number };

/** Every picture and event, oldest first. */
export function stops(incident: IncidentDetail): Stop[] {
  const all: Stop[] = [...incident.pictures.map(({ at, token }) => ({ at, picture: token })), ...incident.events.map(({ at }, event) => ({ at, event }))];
  return all.sort((a, b) => a.at - b.at);
}

/** A moment that is pointed at, before it is chosen. */
export interface Pointed {
  at: number;
  picture: IncidentPicture | undefined;
}

/** The picture nearest to `at`, on `camera` when it has any. */
export function nearest(pictures: IncidentPicture[], at: number, camera: string | null): IncidentPicture | undefined {
  const own = pictures.filter((picture) => picture.camera === camera);
  return (own.length > 0 ? own : pictures).reduce<IncidentPicture | undefined>((best, picture) => (!best || Math.abs(picture.at - at) < Math.abs(best.at - at) ? picture : best), undefined);
}
