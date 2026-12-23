import type { Doing, IncidentDetail, IncidentItem } from "../app/api";
import { levelLabel } from "./incidentData";
import { lasting } from "../app/times";

export const DOING: Record<Doing["what"], string> = {
  pictures: "Getting pictures",
  looking: "AI is looking",
  events: "Getting recordings",
  writing: "Writing the report",
  checking: "Checking the report",
};

export const some = (pictures: number) => (pictures === 1 ? "1 picture" : `${pictures} pictures`);

export function unfinished(incident: IncidentDetail): boolean {
  return incident.ended === null || incident.doing !== null || incident.report?.finished === false;
}

export function pending(item: IncidentItem): boolean {
  return item.threat === null && (item.ended === null || item.doing !== null);
}

export function progress(incident: IncidentDetail, now: number): { text: string; busy: boolean } | null {
  if (!unfinished(incident)) return null;
  const { doing, events } = incident;
  if (doing) {
    const text = {
      pictures: "Getting pictures from Frigate…",
      looking: `The AI is looking at ${some(doing.pictures)}…`,
      events: "It is over. Getting what Frigate recorded…",
      writing: `Writing the report from ${some(doing.pictures)}…`,
      checking: "A second AI is checking the report and drawing what happened…",
    }[doing.what];
    return { text, busy: true };
  }
  if (incident.ended !== null) return { text: "It is over. The report comes next.", busy: false };
  const seen = events.filter((event) => event.camera);
  if (seen.length > 0 && seen.every((event) => event.until !== null)) {
    const since = Math.max(...seen.map((event) => event.until ?? 0));
    return { text: `Quiet for ${lasting(now - since)}. It ends after 2 minutes without anything new.`, busy: false };
  }
  return { text: "Watching. The AI looks again when something changes.", busy: false };
}

export function news(before: IncidentDetail, after: IncidentDetail): string | null {
  if (after.report?.finished && !before.report?.finished) return "The report is finished.";
  if (before.ended === null && after.ended !== null && !after.report) return "It is over. There is no report.";
  if (after.threat !== before.threat) return after.threat ? `${levelLabel(after.threat)}. ${after.title}` : after.title;
  const more = after.pictures.length - before.pictures.length;
  if (more > 0) return more === 1 ? "A new picture." : `${more} new pictures.`;
  return null;
}
