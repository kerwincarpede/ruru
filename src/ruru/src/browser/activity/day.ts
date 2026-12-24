import type { Assessment, IncidentDetail, IncidentItem, Verdict } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { laterAlarms } from "../cause";
import { pictureKey } from "../incidents/pictures";
import { camerasOf } from "../incidents/place";
import { answerOf, camerasLookedAt, camerasReported, makeLink, sensorsOf, stopsOf, type Link, type Stop, type Tone } from "./model";
import { mapOf, type TimeMap } from "./time";

type Threat = Assessment["threat"];

export interface DayIncident {
  item: IncidentItem;
  opened: number;
  settled: number;
  looked: number | null;
  judged: number;
  answered: number;
}

export interface DayNode {
  key: string;
  name: string;
  kind: "alarm" | "camera" | "asked" | "threat" | "answer";
  threat?: Threat;
  verdict?: Verdict | null;
  tone: Tone;
  lit: { incident: number; at: number }[];
  faces: { at: number; picture: string }[];
}

export interface DayStory {
  map: TimeMap;
  incidents: DayIncident[];
  sources: DayNode[];
  cameras: DayNode[];
  threats: DayNode[];
  answers: DayNode[];
  links: Link[];
  stops: (Stop & { incident: number })[];
  turns: { at: number; incident: number }[];
  joined: boolean;
}

interface Happening {
  incident: number;
  key: string;
  time: number;
  rank: "source" | "later" | "camera" | "look" | "threat" | "answer";
}

const RANKS: Happening["rank"][] = ["source", "later", "camera", "look", "threat", "answer"];
const THREATS: Threat[] = ["high", "medium", "low", "none", null];
const VERDICTS: (Verdict | null)[] = ["confirmed", "dismissed", null];
const HOUR = 3600;

interface Told {
  item: IncidentItem;
  detail: IncidentDetail | null;
  sources: { key: string; name: string; kind: DayNode["kind"] }[];
  cameras: string[];
  recorded: Set<string>;
  used: string[];
  asked: boolean;
  seenByLook: boolean;
  answer: { verdict: Verdict; at: number | null } | null;
  happenings: Omit<Happening, "incident">[];
}

const sourceKey = (kind: string, name: string) => `source:${kind}:${name}`;

function tell(item: IncidentItem, detail: IncidentDetail | null, now: number): Told {
  const { started, startedBy, alarms } = item;
  const happenings: Told["happenings"] = [];
  const add = (key: string, time: number, rank: Happening["rank"]) => happenings.push({ key, time: Math.max(time, started), rank });
  const sources: Told["sources"] = [];
  const source = (kind: DayNode["kind"], name: string, time: number, rank: "source" | "later") => {
    const key = sourceKey(kind, name);
    if (sources.some((one) => one.key === key)) return;
    sources.push({ key, name, kind });
    add(key, time, rank);
  };
  if (startedBy.kind === "alarm") {
    const at = alarms.find((alarm) => Math.abs(alarm.at - started) <= 1)?.at ?? started;
    for (const sensor of sensorsOf(startedBy.sensors, at)) source("alarm", sensor.name, sensor.at ?? started, "source");
  } else if (startedBy.kind === "camera") {
    const camera = startedBy.camera ?? item.cameras[0];
    source("camera", camera ? cameraLabel(camera) : "Camera not known", started, "source");
  } else source("asked", startedBy.kind === "recent" ? "Recent events" : "Request", started, "source");
  for (const { at, sensors } of laterAlarms(item)) for (const sensor of sensorsOf(sensors, at)) source("alarm", sensor.name, sensor.at ?? at, "later");

  const recorded = new Set<string>();
  let last = started;
  for (const camera of camerasOf(item, detail)) {
    const times = [...(detail?.events ?? []), ...(detail?.pictures ?? item.moments)].filter((one) => one.camera === camera).map(({ at }) => at);
    if (times.length === 0) continue;
    recorded.add(camera);
    const first = Math.max(started, Math.min(...times));
    last = Math.max(last, first);
    add(`camera:${camera}`, first, "camera");
  }
  const cameras = camerasOf(item, detail).filter((camera) => detail === null || recorded.has(camera));
  const looks = (detail?.assessments ?? []).slice().sort((a, b) => a.at - b.at);
  const answer = answerOf(item, detail);
  const before = looks.filter(({ at }) => !answer?.at || at <= answer.at);
  const deciding = before[before.length - 1] ?? looks[0];
  const seenByLook = deciding !== undefined && deciding.threat === item.threat;
  const asked = looks.length > 0 || item.threat !== null;
  const over = Math.max(last, item.ended ?? now);
  if (looks.length > 0) add("ai", looks[0].at, "look");
  const judged = asked ? (seenByLook ? deciding.at : over) : last;
  add("threat", judged, "threat");
  add("answer", answer?.at ?? judged, "answer");
  const used = detail ? [...new Set([...camerasLookedAt(detail), ...camerasReported(detail)])] : [];
  return { item, detail, sources, cameras, recorded, used, asked, seenByLook, answer, happenings };
}

export function tellDay(inside: IncidentItem[], detailOf: (id: string) => IncidentDetail | null, now: number): DayStory | null {
  if (inside.length === 0) return null;
  const told = inside
    .slice()
    .sort((a, b) => a.started - b.started)
    .map((item) => tell(item, detailOf(item.id), now));

  const all = told
    .flatMap(({ happenings }, incident) => happenings.map((one): Happening => ({ ...one, incident })))
    .sort((a, b) => a.time - b.time || a.incident - b.incident || RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));
  const plays = told.map(() => new Map<string, number>());
  const opened: number[] = [];
  const turns: { at: number; incident: number }[] = [];
  let before: (Happening & { play: number }) | null = null;
  for (const one of all) {
    const mine = plays[one.incident];
    const latest = Math.max(0, ...mine.values());
    const wait = before ? one.time - before.time : 0;
    let step = 0;
    if (before?.incident === one.incident) step = wait > 0 ? 0.2 + Math.min(0.5, Math.log2(1 + wait / 30) * 0.07) : 0;
    else if (before && one.rank === "source") step = 1.15 + Math.min(1.2, (wait / HOUR) * 0.2);
    else if (before) step = wait > 0 ? 0.3 : 0.12;
    const needs = {
      source: 0,
      later: latest + 0.25,
      camera: (opened[one.incident] ?? 0) + 0.62,
      look: latest + 0.55,
      threat: (mine.get("ai") ?? latest) + 0.45,
      answer: (mine.get("threat") ?? latest) + 0.5,
    }[one.rank];
    const play: number = Math.max(before ? before.play + step : 0.5, needs);
    mine.set(one.key, play);
    if (one.rank === "source") opened[one.incident] ??= play;
    turns.push({ at: play, incident: one.incident });
    before = { ...one, play };
  }

  const times = all.map(({ time }) => time);
  const at = turns.map((turn) => turn.at);
  const end = Math.max(...told.map(({ item }) => item.ended ?? now));
  if (end > times[times.length - 1]) {
    times.push(end);
    at.push(at[at.length - 1] + 1.4);
  }
  const kneeTimes: number[] = [];
  const kneePlays: number[] = [];
  times.forEach((time, index) => {
    kneeTimes.push(time);
    kneePlays.push(at[index]);
    const gap = at[index + 1] - at[index];
    if (gap > 0.1 && times[index + 1] > time) {
      kneeTimes.push(time);
      kneePlays.push(at[index] + Math.min(0.3, gap * 0.4));
    }
  });
  const map = mapOf(kneeTimes, kneePlays, at[at.length - 1] + 1.6, HOUR);

  const incidents = told.map(({ item }, index): DayIncident => {
    const mine = plays[index];
    const judged = mine.get("threat") as number;
    const others = [...mine].filter(([key]) => key !== "answer").map(([, play]) => play);
    return { item, opened: opened[index], settled: Math.max(...others), looked: mine.get("ai") ?? null, judged, answered: mine.get("answer") as number };
  });

  const nodes = new Map<string, DayNode>();
  const node = (key: string, made: Omit<DayNode, "key" | "lit" | "faces">, incident: number, play: number) => {
    const one = nodes.get(key) ?? { key, ...made, lit: [], faces: [] };
    nodes.set(key, one);
    if (!one.lit.some((lit) => lit.incident === incident)) one.lit.push({ incident, at: play });
    return one;
  };
  const faceOf = (index: number, camera: string) => {
    const { item, detail } = told[index];
    const picture = detail?.pictures.filter((one) => one.camera === camera).sort((a, b) => a.at - b.at)[0];
    return picture && pictureKey(item.id, picture.token);
  };
  const links = new Map<string, Link>();
  const join = (from: string, to: string, tone: Tone, incident: number, play: number, light: { travel: number; face?: string } | null, dashed = false) => {
    const key = `${from}>${to}`;
    const one = links.get(key) ?? makeLink(from, to, { tone, style: "heat", dashed: true });
    links.set(key, one);
    one.dashed &&= dashed;
    one.incidents.push(incident);
    one.lit.push(play);
    if (light) one.pulses.push({ at: play, ...light });
  };

  told.forEach(({ item, sources, cameras, recorded, used, asked, seenByLook, answer }, index) => {
    const mine = plays[index];
    const { judged, answered, looked, opened: start } = incidents[index];
    for (const { key, name, kind } of sources) node(key, { name, kind, tone: kind === "alarm" ? "alarm" : "accent" }, index, mine.get(key) as number);
    for (const camera of cameras) {
      const key = `camera:${camera}`;
      const play = mine.get(key) ?? start;
      const there = recorded.has(camera);
      const face = faceOf(index, camera);
      const shown = node(key, { name: cameraLabel(camera), kind: "camera", tone: "accent" }, index, play);
      if (face) shown.faces.push({ at: play, picture: face });
      for (const source of sources) {
        const arrives = Math.max(play, (mine.get(source.key) as number) + (there ? 0.6 : 0));
        join(source.key, key, source.kind === "alarm" ? "alarm" : "accent", index, arrives, there ? { travel: 0.55, face } : null, !there);
      }
      if (asked && used.includes(camera)) {
        const arrives = Math.max(looked ?? judged, play + 0.5);
        join(key, "ai", "accent", index, arrives, looked === null ? null : { travel: 0.5, face });
      }
    }
    const threat = `threat:${item.threat}`;
    node(threat, { name: "", kind: "threat", threat: item.threat, tone: item.threat === "high" ? "alarm" : "plain" }, index, judged);
    if (asked) join("ai", threat, item.threat === "high" ? "alarm" : "ai", index, judged, seenByLook ? { travel: 0.4 } : null);
    else for (const camera of cameras) join(`camera:${camera}`, threat, "plain", index, judged, null, true);
    if (cameras.length === 0) for (const { key } of sources) join(key, asked ? "ai" : threat, "plain", index, judged, null, true);
    const verdict = answer?.verdict ?? null;
    const tone: Tone = verdict === null ? "plain" : verdict === "confirmed" ? "alarm" : "fine";
    node(`answer:${verdict}`, { name: "", kind: "answer", verdict, tone }, index, answered);
    join(threat, `answer:${verdict}`, tone, index, answered, answer?.at ? { travel: 0.45 } : null, verdict === null);
  });

  const made = [...nodes.values()];
  for (const one of made) {
    one.lit.sort((a, b) => a.at - b.at);
    one.faces.sort((a, b) => a.at - b.at);
  }
  const first = ({ lit }: DayNode) => lit[0].at;
  const stops = incidents.flatMap(({ settled, answered }, incident) => [
    { play: settled, key: `incident:${incident}`, incident },
    ...(answered - settled > 1 ? [{ play: answered, key: `incident:${incident}`, incident }] : []),
  ]);
  return {
    map,
    incidents,
    sources: made.filter(({ key }) => key.startsWith("source:")).sort((a, b) => Number(b.kind === "alarm") - Number(a.kind === "alarm") || first(a) - first(b)),
    cameras: made.filter(({ key }) => key.startsWith("camera:")),
    threats: made.filter(({ kind }) => kind === "threat").sort((a, b) => THREATS.indexOf(a.threat as Threat) - THREATS.indexOf(b.threat as Threat)),
    answers: made.filter(({ kind }) => kind === "answer").sort((a, b) => VERDICTS.indexOf(a.verdict as Verdict | null) - VERDICTS.indexOf(b.verdict as Verdict | null)),
    links: [...links.values()],
    stops: stopsOf(stops) as DayStory["stops"],
    turns,
    joined: told.some(({ item }) => laterAlarms(item).length > 0),
  };
}

export function currentAt({ turns }: DayStory, play: number): number | null {
  let found: number | null = null;
  for (const { at, incident } of turns) {
    if (at > play + 0.001) break;
    found = incident;
  }
  return found;
}
