import type { Footage, IncidentDetail, IncidentItem } from "../app/api";

export function incidentItem(more: Partial<IncidentItem> = {}): IncidentItem {
  return {
    id: "1000-ab",
    title: "Person at the gate",
    started: 1000,
    ended: 1060,
    recent: false,
    cameras: ["front_door"],
    threat: "none",
    picture: "p0",
    summary: "A person waits, then leaves.",
    response: null,
    doing: null,
    startedBy: { kind: "camera", camera: "front_door", mode: null, sensors: [] },
    alarms: [],
    moments: [],
    ...more,
  };
}

export function footage(pieces: [camera: string, from: number, to: number][], more: Partial<Footage> = {}): Footage {
  let at = 0;
  const all = pieces.map(([camera, from, to]) => {
    const piece = { camera, from: from * 1000, to: to * 1000, at, tracked: [] };
    at += (to - from) * 1000;
    return piece;
  });
  return { number: 1, length: at, pieces: all, triggers: [], more: false, cut: false, missing: false, ...more };
}

export function incidentDetail(more: Partial<IncidentDetail> = {}): IncidentDetail {
  const pictures = more.pictures ?? [];
  return {
    ...incidentItem({ moments: pictures.map(({ camera, at }) => ({ camera, at })) }),
    pictures,
    events: [],
    assessments: [],
    responses: [],
    report: null,
    footage: null,
    video: null,
    edit: null,
    ...more,
  };
}
