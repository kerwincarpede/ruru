import type { IncidentItem } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { clock, dayName, exactClock } from "../../app/times";
import { whole } from "../../ui/names";
import { causeOf } from "../cause";
import { levelLabel, VERDICTS } from "../incidentData";
import type { DayStory } from "./day";
import type { IncidentStory } from "./model";

export interface Line {
  time: string | null;
  text: string;
}

const NO_TIME = "Time not recorded";
const some = (count: number) => (count === 1 ? "1 picture" : `${count} pictures`);

export function readIncident(story: IncidentStory): Line[] {
  const { sources, tracks, looks, report, answer, links, started } = story;
  const lines: (Line & { at: number })[] = [];
  const add = (at: number | null, text: string, last = started) => lines.push({ at: at ?? last, time: at === null ? null : exactClock(at), text });
  for (const { name, at, kind, later } of sources) {
    const said = kind === "alarm" ? (later ? "The alarm went off as well" : "The alarm went off") : kind === "camera" ? "Started by a camera" : "Asked for";
    add(at, name === "Alarm" ? said : `${said}: ${name}`);
  }
  for (const { name, about, shots, seen, lit, id } of tracks) {
    const pictures = shots.length > 0 && !about.startsWith(some(shots.length)) ? `, ${some(shots.length)}` : "";
    const begun = seen[0]?.from ?? lit[0];
    const first = begun === undefined ? null : story.map.toTime(begun);
    if (about) add(first, `${name}: ${about}${pictures}`);
    const uses = links.filter(({ from }) => from === `camera:${id}`).map(({ to }) => to);
    if (uses.includes("report")) lines.push({ at: Infinity, time: null, text: `The report uses ${name}` });
  }
  for (const { at, threat } of looks) add(at, `The AI looked: ${levelLabel(threat)}`);
  if (report) {
    lines.push({ at: Infinity, time: report.finished ? NO_TIME : null, text: report.finished ? `Report: ${levelLabel(report.threat)}. ${report.summary}` : "The report is being written" });
    for (const { play, text } of report.steps) add(story.map.toTime(play), `From the report: ${text}`);
  }
  if (answer) lines.push({ at: answer.at ?? Infinity, time: answer.at === null ? NO_TIME : exactClock(answer.at), text: `Answer: ${VERDICTS[answer.verdict]}` });
  else lines.push({ at: Infinity, time: null, text: "No answer yet" });
  return lines.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at)).map(({ time, text }) => ({ time, text }));
}

function readDayIncident(item: IncidentItem): Line {
  const { words, later, alarm } = causeOf(item);
  const cause = [`${alarm ? "Alarm: " : "Started by "}${whole(words)}`, ...later.map(whole)].join(". ");
  const seen = item.cameras.length > 0 ? ` Cameras: ${item.cameras.map(cameraLabel).join(", ")}.` : "";
  const answer = item.response ? VERDICTS[item.response] : "No answer";
  return { time: clock(item.started), text: `${item.title}. ${cause}.${seen} ${levelLabel(item.threat)}. ${answer}.` };
}

export const readDay = (story: DayStory): Line[] => story.incidents.map(({ item }) => readDayIncident(item));

const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const MINUTE = 60;
let last = { minute: -1, asked: -1, text: "" };

export function shortDate(at: number): string {
  const minute = Math.floor(at / MINUTE);
  const asked = Math.floor(Date.now() / 1000 / MINUTE);
  if (minute === last.minute && asked === last.asked) return last.text;
  const name = dayName(at);
  last = { minute, asked, text: /^(Today|Yesterday)$/.test(name) ? name : DAY.format(at * 1000).replace(",", "") };
  return last.text;
}
