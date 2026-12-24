import type { IncidentDetail, IncidentReport, Statement } from "../app/api";
import { incidentDetail } from "./incidents";
import type { Layout } from "../browser/layout";
import type { Room } from "../browser/activity/room";

export const START = Math.floor(new Date("2026-12-20T14:00:00").getTime() / 1000);
export const HOUR = 3600;

export const said = (text: string, ...pictures: string[]): Statement => ({ text, cites: pictures.map((picture) => ({ picture })) });

export function report(more: Partial<IncidentReport> = {}): IncidentReport {
  return { finished: true, threat: "low", confidence: "high", summary: [said("A person waited.")], observations: [], conclusions: [], uncertainties: [], diagram: null, why: "", model: "one", reviewer: "", corrected: "", ...more };
}

export const picture = (camera: string, at: number) => ({ token: `${camera}-${at}`, camera, at });
export const look = (at: number, threat: IncidentDetail["threat"], ...pictures: string[]) => ({ at, threat, confidence: null, seen: "", why: "", model: "one", pictures });

export function seen(camera: string, from: number, until: number | null, what = "Person") {
  return { camera, at: from, until, what };
}

export function busy(cameras: number, each: number, more: Partial<IncidentDetail> = {}): IncidentDetail {
  const names = Array.from({ length: cameras }, (_, index) => `camera_${index + 1}`);
  const pictures = names.flatMap((name, index) => Array.from({ length: each }, (_, one) => picture(name, START + index * 9 + one * 23)));
  return incidentDetail({
    id: `busy-${cameras}`,
    started: START,
    ended: START + 300,
    threat: "low",
    cameras: names,
    pictures,
    events: names.map((name, index) => seen(name, START + index * 9, START + index * 9 + 30)),
    assessments: [look(START + 40, "low", ...pictures.slice(0, 3).map(({ token }) => token))],
    responses: [{ response: "dismissed", at: START + 320, by: null }],
    response: "dismissed",
    report: report({ observations: [said("Seen.", pictures[0]?.token ?? "none")], diagram: { steps: [{ at: START + 3, text: "It began", cites: [{ picture: pictures[0]?.token ?? "none" }] }] } as never }),
    startedBy: { kind: "alarm", camera: null, mode: "away", sensors: [{ name: "Gate beam", at: START }] },
    alarms: [{ at: START, sensors: [{ name: "Gate beam", at: START }] }] as never,
    ...more,
  });
}

export function room(width: number, height: number, layout: Layout): Room {
  return { width, height, layout, scale: 1, measure: (text, size) => text.length * size * 0.54 };
}

export const ROOMS: [string, Room][] = [
  ["a phone", room(390, 600, "phone")],
  ["a phone with its bars", room(390, 440, "phone")],
  ["a small phone", room(360, 456, "phone")],
  ["a split view", room(507, 526, "phone")],
  ["a turned phone", room(844, 230, "low")],
  ["a Fold", room(859, 706, "top")],
  ["the smallest Fold", room(740, 596, "top")],
  ["a turned Fold", room(954, 616, "side")],
  ["the lowest Fold", room(860, 516, "side")],
  ["a half folded Fold", room(954, 616, "table")],
  ["an upright iPad", room(834, 986, "top")],
  ["a large iPad", room(1024, 1146, "top")],
  ["a turned iPad", room(1210, 606, "side")],
  ["an iPad mini", room(1133, 526, "side")],
  ["a small window", room(1080, 600, "desk")],
  ["a laptop", room(1280, 552, "desk")],
  ["a computer", room(1440, 732, "desk")],
  ["a large screen", room(1920, 912, "desk")],
  ["a huge screen", room(2560, 1272, "desk")],
];
