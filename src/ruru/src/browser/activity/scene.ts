import type { Plan } from "./arrange";
import type { Lane } from "./lanes";
import type { Box } from "./room";
import { dayPaths, inView, linksOf, type DayPlan, type Scrolled } from "./arrangeDay";
import type { DayStory } from "./day";
import type { IncidentStory, Link, Tone } from "./model";
import type { Path } from "./paths";

export interface Glow {
  key: string;
  x: number;
  y: number;
  r: number;
  box: Box | null;
  tone: Tone;
  lit: number[];
  busy: [number, number][];
  open: boolean;
}

export interface Scene {
  width: number;
  height: number;
  total: number;
  live: boolean;
  links: { link: Link; path: Path; faint: boolean }[];
  plan: unknown;
  lanes: Lane[];
  ticks: { x: number; from: number; to: number }[];
  glows: Glow[];
  cited: { play: number; keys: Set<string> }[];
  cuts: number[];
}

const ROUND = 0.62;
export const EDGE = 1.6;

function round(key: string, x: number, y: number, r: number, tone: Tone, more: Partial<Glow> = {}): Glow {
  return { key, x, y, r, box: null, tone, lit: [], busy: [], open: false, ...more };
}

function squared(key: string, box: Box, tone: Tone, lit: number[]): Glow {
  return round(key, box.x + box.w / 2, box.y + box.h / 2, box.h * ROUND, tone, { box, lit });
}

function cutsOf({ links, lanes, glows, cited }: Omit<Scene, "cuts" | "ticks" | "plan" | "width" | "height" | "total" | "live">): number[] {
  const cuts = [
    0,
    ...glows.flatMap(({ lit, busy }) => [...lit, ...busy.flat()]),
    ...links.flatMap(({ link }) => [...link.lit, ...link.busy.flat(), ...link.pulses.map(({ at }) => at)]),
    ...lanes.flatMap(({ track }) => [track.lit[0] ?? 0, track.end, ...track.seen.flatMap(({ from, to }) => [from, to]), ...track.shots.map(({ play }) => play)]),
    ...cited.map(({ play }) => play),
  ];
  return [...new Set(cuts)].sort((a, b) => a - b);
}

export function sceneOfIncident(story: IncidentStory, plan: Plan): Scene {
  const links = story.links.flatMap((link) => {
    const path = plan.paths.get(link.key);
    return path ? [{ link, path, faint: false }] : [];
  });
  const glows: Glow[] = plan.lanes.map(({ track, camera }) => {
    const link = story.links.find(({ key }) => key === `hub>${track.key}`);
    return round(track.key, camera.x, camera.y, camera.r, "accent", { lit: track.lit, busy: link?.busy ?? [], open: track.open });
  });
  if (!plan.docked) {
    for (const { source, box } of plan.sources) glows.push(squared(source.key, box, source.kind === "alarm" ? "alarm" : "accent", [source.lit]));
    if (plan.hub) glows.push(round("hub", plan.hub.x, plan.hub.y, plan.hub.r, story.alarm ? "alarm" : "accent", { lit: [story.opened] }));
    glows.push(round("ai", plan.ai.x + plan.ai.w / 2, plan.ai.y + plan.ai.h / 2, plan.ai.h / 2, "ai", { lit: story.looks.map(({ play }) => play) }));
    if (story.answer) glows.push(squared("answer", plan.answer, story.answer.verdict === "confirmed" ? "alarm" : "fine", story.answer.lit === null ? [] : [story.answer.lit]));
  }
  const cited = (story.report?.steps ?? []).map(({ play, cameras }) => ({ play, keys: new Set(cameras.map((camera) => `camera:${camera}>report`)) }));
  const parts = { links, lanes: plan.lanes, glows, cited };
  const { x: aside, y: over } = plan.docked?.view ?? { x: 0, y: 0 };
  const foot = Math.max(0, ...plan.lanes.map(({ band }) => band.y + band.h));
  const ticks = plan.clocks.filter(({ note }) => !note).map(({ x, y }) => ({ x: x - aside, from: y - over, to: foot }));
  return { width: plan.width, height: plan.height, total: story.map.total, live: story.live, plan, ticks, ...parts, cuts: cutsOf(parts) };
}

export function sceneOfDay(story: DayStory, plan: DayPlan, scrolled: Scrolled = { sources: 0, cameras: 0 }): Scene {
  const { paths, faint } = dayPaths(story, plan, scrolled);
  const links = linksOf(story, plan).flatMap((link) => {
    const path = paths.get(link.key);
    return path ? [{ link, path, faint: faint.has(link.key) }] : [];
  });
  const seen = [...inView(plan.sources, scrolled.sources), ...inView(plan.cameras, scrolled.cameras)].filter(({ there }) => there);
  const glows = [...plan.nodes, ...seen].map(({ node, box }) => squared(node.key, box, node.tone, node.lit.map(({ at }) => at)));
  const looked = story.incidents.flatMap((one) => (one.looked === null ? [] : [one.looked])).sort((a, b) => a - b);
  glows.push(round("ai", plan.ai.x + plan.ai.w / 2, plan.ai.y + plan.ai.h / 2, plan.ai.h * ROUND, "ai", { lit: looked }));
  const parts = { links, lanes: [], glows, cited: [] };
  return { width: plan.width, height: plan.height, total: story.map.total, live: false, plan, ticks: [], ...parts, cuts: cutsOf(parts) };
}

export function atEdge({ live, total }: Pick<Scene, "live" | "total">, play: number): boolean {
  return live && play >= total - EDGE;
}

export function within(spans: [number, number][], play: number): boolean {
  return spans.some(([from, to]) => play >= from && play < to);
}
