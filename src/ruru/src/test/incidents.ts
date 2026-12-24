import type { IncidentDetail, IncidentItem } from "../app/api";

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

export function incidentDetail(more: Partial<IncidentDetail> = {}): IncidentDetail {
  const pictures = more.pictures ?? [];
  return {
    ...incidentItem({ moments: pictures.map(({ camera, at }) => ({ camera, at })) }),
    pictures,
    events: [],
    assessments: [],
    responses: [],
    report: null,
    ...more,
  };
}
