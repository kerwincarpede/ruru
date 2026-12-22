import type { Doing, IncidentDetail, IncidentItem } from "../app/api";
import { levelLabel } from "./incidentData";
import { lasting } from "./times";

/** What Ruru is doing about an incident, for a small space. */
export const DOING: Record<Doing["what"], string> = {
  pictures: "Getting pictures",
  looking: "AI is looking",
  events: "Getting recordings",
  writing: "Writing the report",
};

export const some = (pictures: number) => (pictures === 1 ? "1 picture" : `${pictures} pictures`);

/** Whether there is more to come: it is open, or its report is not done. */
export function unfinished(incident: IncidentDetail): boolean {
  return incident.ended === null || !incident.report?.finished;
}

/** No answer from the AI yet, which is not the same as one that failed. Neither looks safe. */
export function pending(item: IncidentItem): boolean {
  return item.threat === null && (item.ended === null || item.doing !== null);
}

/** One line on what Ruru is doing, or null when there is no more to come. */
export function progress(incident: IncidentDetail, now: number): { text: string; busy: boolean } | null {
  if (!unfinished(incident)) return null;
  const { doing, events } = incident;
  if (doing) {
    const text = {
      pictures: "Getting pictures from Frigate…",
      looking: `The AI is looking at ${some(doing.pictures)}…`,
      events: "It is over. Getting what Frigate recorded…",
      writing: `Writing the report from ${some(doing.pictures)}…`,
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

/** What to tell someone who can't see the page change, or null when nothing did that matters. */
export function news(before: IncidentDetail, after: IncidentDetail): string | null {
  if (after.report?.finished && !before.report?.finished) return "The report is finished.";
  if (after.threat !== before.threat) return after.threat ? `${levelLabel(after.threat)}. ${after.title}` : after.title;
  const more = after.pictures.length - before.pictures.length;
  if (more > 0) return more === 1 ? "A new picture." : `${more} new pictures.`;
  return null;
}
