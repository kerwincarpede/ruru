import type { Assessment, Cite, IncidentDetail, IncidentEvent, IncidentItem, IncidentReport, Statement, Verdict } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock, lasting } from "../../app/times";
import { laterAlarms } from "../cause";
import { live } from "../checks";
import { camerasOf, momentsOf, spanOf, type Moment } from "../incidents/place";
import { clamp, mapTimes, type TimeMap } from "./time";

export type Tone = "accent" | "alarm" | "ai" | "fine" | "plain";

export interface Pulse {
  at: number;
  travel: number;
  face?: string;
}

export interface Link {
  key: string;
  from: string;
  to: string;
  tone: Tone;
  style: "flow" | "still" | "heat";
  dashed: boolean;
  lit: number[];
  pulses: Pulse[];
  busy: [number, number][];
  open: boolean;
  origin: number | null;
  incidents: number[];
}

export interface Source {
  key: string;
  kind: "alarm" | "camera" | "asked";
  name: string;
  about: string;
  at: number | null;
  lit: number;
  later: boolean;
}

export interface Seen {
  from: number;
  to: number;
  open: boolean;
}

export interface Shot {
  key: string;
  camera: string;
  token: string | null;
  at: number;
  play: number;
}

export interface Track {
  key: string;
  id: string;
  name: string;
  about: string;
  seen: Seen[];
  shots: Shot[];
  lit: number[];
  end: number;
  open: boolean;
  first: number;
}

export interface Look {
  at: number;
  play: number;
  threat: Assessment["threat"];
}

export interface ReportStep {
  play: number;
  text: string;
  cameras: string[];
}

export interface Report {
  finished: boolean;
  threat: Assessment["threat"];
  steps: ReportStep[];
  summary: string;
}

export interface Answer {
  verdict: Verdict;
  at: number | null;
  lit: number | null;
}

export interface Stop {
  play: number;
  key: string;
}

export interface IncidentStory {
  map: TimeMap;
  started: number;
  opened: number;
  alarm: boolean;
  live: boolean;
  known: boolean;
  sources: Source[];
  tracks: Track[];
  moments: (Moment & { play: number })[];
  looks: Look[];
  report: Report | null;
  answer: Answer | null;
  links: Link[];
  stops: Stop[];
}

export const NOT_KNOWN = "Sensor not known";
export const SOON = 0.35;
const TRAVEL = 0.65;
const AT_ONCE = 0.3;
const MOST_STEPS = 24;
const AT_THE_START = 5;

export const makeLink = (from: string, to: string, more: Partial<Link>): Link => ({
  key: `${from}>${to}`,
  from,
  to,
  tone: "accent",
  style: "flow",
  dashed: false,
  lit: [],
  pulses: [],
  busy: [],
  open: false,
  origin: null,
  incidents: [],
  ...more,
});

const statements = ({ summary, observations, conclusions, diagram }: IncidentReport): Statement[] => [...summary, ...observations, ...conclusions, ...(diagram?.steps ?? [])];

export function camerasCited(detail: IncidentDetail, cites: Cite[]): string[] {
  const cameras = cites.map((cite) => ("picture" in cite ? detail.pictures.find(({ token }) => token === cite.picture)?.camera : detail.events[cite.event]?.camera));
  return [...new Set(cameras.filter((camera): camera is string => Boolean(camera)))];
}

export function camerasReported(detail: IncidentDetail): string[] {
  return detail.report ? camerasCited(detail, statements(detail.report).flatMap(({ cites }) => cites)) : [];
}

export function camerasLookedAt(detail: IncidentDetail): string[] {
  const tokens = detail.assessments.flatMap(({ pictures }) => pictures);
  return camerasCited(detail, tokens.map((picture) => ({ picture })));
}

export function answerOf(item: IncidentItem, detail: IncidentDetail | null): { verdict: Verdict; at: number | null } | null {
  if (!item.response) return null;
  const said = detail?.responses.findLast(({ response }) => response === item.response);
  return { verdict: item.response, at: said?.at ?? null };
}

export interface Trigger {
  name: string;
  at: number | null;
}

export function sensorsOf(sensors: { name: string; at: number }[] | null, at: number): Trigger[] {
  if (sensors === null) return [{ name: "Alarm", at }];
  if (sensors.length === 0) return [{ name: NOT_KNOWN, at }];
  const seen = new Map<string, Trigger>();
  for (const sensor of sensors) if (!seen.has(sensor.name)) seen.set(sensor.name, sensor);
  return [...seen.values()];
}

function alarmText({ name, at }: Trigger): string {
  const said = name === "Alarm" ? "Went off" : name === NOT_KNOWN ? "Alarm" : "Set off the alarm";
  return at === null ? said : `${said} ${exactClock(at)}`;
}

function firstSources(item: IncidentItem, detail: IncidentDetail | null): Omit<Source, "key" | "lit">[] {
  const { startedBy, started, alarms, cameras } = item;
  if (startedBy.kind === "alarm") {
    const at = alarms.find((alarm) => Math.abs(alarm.at - started) <= 1)?.at ?? started;
    return sensorsOf(startedBy.sensors, at).map((sensor) => ({ kind: "alarm", ...sensor, about: alarmText(sensor), later: false }));
  }
  if (startedBy.kind === "recent") return [{ kind: "asked", name: "Recent events", about: "Asked for a report", at: null, later: false }];
  if (startedBy.kind === "request") {
    const asked = detail?.events.find(({ camera, at }) => !camera && at <= started);
    const name = asked?.what.replace(/^Request: /, "") || "Request";
    return [{ kind: "asked", name, about: asked ? `Asked ${exactClock(asked.at)}` : "Asked Ruru to look", at: asked?.at ?? null, later: false }];
  }
  const camera = startedBy.camera ?? cameras[0];
  if (!camera) return [{ kind: "camera", name: "Camera not known", about: `Started it ${exactClock(started)}`, at: started, later: false }];
  const near = (event: IncidentEvent) => Math.abs(event.at - started);
  const first = detail?.events.filter((event) => event.camera === camera && event.at <= started + AT_THE_START).sort((a, b) => near(a) - near(b))[0];
  const about = first ? `Saw: ${first.what.toLowerCase()} ${exactClock(first.at)}` : `Started it ${exactClock(started)}`;
  return [{ kind: "camera", name: cameraLabel(camera), about, at: first?.at ?? started, later: false }];
}

function laterSources(item: IncidentItem): Omit<Source, "key" | "lit">[] {
  return laterAlarms(item).flatMap(({ at, sensors }) => sensorsOf(sensors, at).map((sensor) => ({ kind: "alarm" as const, ...sensor, about: alarmText(sensor), later: true })));
}

const some = (count: number, one: string) => (count === 1 ? `1 ${one}` : `${count} ${one}s`);

function lasted({ at, until }: IncidentEvent, going: boolean): string {
  if (until === null) return going ? "still there" : "end not recorded";
  return until - at < 1 ? "" : lasting(until - at);
}

function trackText(events: IncidentEvent[], shots: number, known: boolean, going: boolean): string {
  if (events.length === 0) return shots > 0 ? some(shots, "picture") : known ? "Nothing recorded" : "";
  const kinds = [...new Set(events.map(({ what }) => what))];
  if (events.length === 1) return [kinds[0], lasted(events[0], going)].filter(Boolean).join(", ");
  return kinds.length === 1 ? `${kinds[0]} × ${events.length}` : kinds.join(", ");
}

const toneOf = (verdict: Verdict): Tone => (verdict === "confirmed" ? "alarm" : "fine");

export function stopsOf(stops: Stop[]): Stop[] {
  const sorted = [...stops].sort((a, b) => a.play - b.play);
  return sorted.filter(({ play }, index) => index === 0 || play - sorted[index - 1].play > 0.04);
}

export function tellIncident(item: IncidentItem, detail: IncidentDetail | null, now: number): IncidentStory {
  const going = live(item);
  const moments = momentsOf(item, detail);
  const ids = camerasOf(item, detail);
  const events = (detail?.events ?? []).filter(({ camera }) => camera);
  const steps = detail?.report?.diagram?.steps ?? [];
  const said = answerOf(item, detail);
  const first = firstSources(item, detail);
  const again = ({ name, at }: Omit<Source, "key" | "lit">) => first.some((one) => one.name === name && one.at !== null && at !== null && Math.abs(one.at - at) < 1);
  const causes = [...first, ...laterSources(item).filter((one) => !again(one))];
  const { from, to } = spanOf(item, detail, now);
  const known = [
    item.started,
    item.ended ?? now,
    ...events.flatMap(({ at, until }) => (until === null ? [at] : [at, until])),
    ...moments.map(({ at }) => at),
    ...(detail?.assessments ?? []).map(({ at }) => at),
    ...steps.map(({ at }) => at),
    ...causes.flatMap(({ at }) => (at === null ? [] : [at])),
    ...(said?.at ? [said.at] : []),
  ];
  const map = mapTimes(known, { easy: Math.max(20, (to - from) / 5), total: clamp(10 + moments.length * 0.5 + ids.length * 0.4, 12, 28), before: 1.7, after: 1.5 });
  const { toPlay } = map;

  const sources = causes.map((cause, index): Source => {
    const early = cause.at === null || cause.at <= map.first;
    return { ...cause, key: `source:${index}`, lit: early ? SOON : toPlay(cause.at as number) };
  });
  const opened = Math.min(sources[0].lit + TRAVEL, Math.max(toPlay(item.started), 1));
  const links: Link[] = [];
  const stops: Stop[] = sources.map(({ key, lit }) => ({ play: lit, key }));
  for (const { key, kind, lit } of sources) links.push(makeLink(key, "hub", { tone: kind === "alarm" ? "alarm" : "accent", lit: [lit + TRAVEL], pulses: [{ at: lit + TRAVEL, travel: 0.6 }] }));

  const shots = (detail?.pictures ?? item.moments.map((one) => ({ ...one, token: null }))).map(({ camera, at, token }, index): Shot => ({ key: `shot:${index}`, camera, at, token, play: toPlay(at) }));
  const tracks = ids
    .map((id): Track => {
      const key = `camera:${id}`;
      const mine = events.filter(({ camera }) => camera === id);
      const taken = shots.filter(({ camera }) => camera === id).sort((a, b) => a.at - b.at);
      const seen = mine.map(({ at, until }) => ({ from: toPlay(at), to: toPlay(until ?? (going ? now : at)), open: going && until === null }));
      const arrivals = [...mine.map(({ at }) => at), ...(taken.length > 0 && !(mine[0]?.at <= taken[0].at) ? [taken[0].at] : [])].sort((a, b) => a - b);
      const lit = arrivals.map(toPlay);
      const open = seen.some((one) => one.open);
      links.push(
        makeLink("hub", key, {
          dashed: arrivals.length === 0,
          lit: lit.length > 0 ? [Math.max(lit[0], opened)] : [],
          pulses: arrivals.filter((at) => at >= item.started).map((at) => ({ at: toPlay(at), travel: 0.55 })),
          busy: seen.map((one) => [one.from, Math.max(one.to, one.from + AT_ONCE)]),
          open,
        }),
      );
      for (const play of lit) stops.push({ play, key });
      for (const shot of taken) stops.push({ play: shot.play, key: shot.key });
      return {
        key,
        id,
        name: cameraLabel(id),
        about: trackText(mine, taken.length, detail !== null, going),
        seen,
        shots: taken,
        lit,
        end: Math.max(0, ...seen.map((one) => one.to), ...taken.map(({ play }) => play)),
        open,
        first: arrivals[0] ?? Infinity,
      };
    })
    .sort((a, b) => (a.first === b.first ? 0 : a.first - b.first));

  const looks = (detail?.assessments ?? []).map(({ at, threat }) => ({ at, threat, play: toPlay(at) })).sort((a, b) => a.play - b.play);
  for (const { play } of looks) stops.push({ play, key: "ai" });
  for (const id of detail ? camerasLookedAt(detail) : []) {
    const used = shots.filter(({ camera, token }) => camera === id && detail?.assessments.some(({ pictures }) => token !== null && pictures.includes(token)));
    const times = (detail?.assessments ?? []).filter(({ pictures }) => used.some(({ token }) => pictures.includes(token as string))).map(({ at }) => toPlay(at)).sort((a, b) => a - b);
    links.push(makeLink(`camera:${id}`, "ai", { tone: "ai", origin: Math.min(...used.map(({ play }) => play)), lit: [times[0]], pulses: times.map((at) => ({ at, travel: 0.8 })) }));
  }

  const written = detail?.report ?? null;
  let report: Report | null = null;
  if (detail && written) {
    report = {
      finished: written.finished,
      threat: written.threat,
      summary: written.summary.map(({ text }) => text).join(" "),
      steps: steps
        .slice(0, MOST_STEPS)
        .map(({ at, text, cites }) => ({ play: toPlay(at), text, cameras: camerasCited(detail, cites) }))
        .sort((a, b) => a.play - b.play),
    };
    if (looks.length > 0 || written.model) links.push(makeLink("ai", "report", { tone: "ai", style: "still", open: going }));
    for (const id of camerasReported(detail)) if (ids.includes(id)) links.push(makeLink(`camera:${id}`, "report", { tone: "plain", style: "still", dashed: true }));
  }

  const lit = said && said.at !== null ? toPlay(said.at) : null;
  const answer = said && { ...said, lit };
  links.push(makeLink("hub", "answer", { tone: said ? toneOf(said.verdict) : "plain", dashed: !said, lit: said ? [lit ?? 0] : [], pulses: lit === null ? [] : [{ at: lit, travel: 1.1 }] }));
  if (lit !== null) stops.push({ play: lit, key: "answer" });

  return {
    map,
    started: item.started,
    opened,
    alarm: item.startedBy.kind === "alarm",
    live: going,
    known: detail !== null,
    sources,
    tracks,
    moments: moments.map((moment) => ({ ...moment, play: toPlay(moment.at) })),
    looks,
    report,
    answer,
    links,
    stops: stopsOf(stops),
  };
}
