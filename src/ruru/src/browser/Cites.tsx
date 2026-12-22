import type { Cite, IncidentDetail } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { eventNumbers, pictureAddress } from "./incidentData";
import type { Pointed } from "./lanes";
import type { Watching } from "./watching";

export interface CitesProps {
  incident: IncidentDetail;
  watching: Watching;
  /** Shows a moment on the lanes before it is chosen, or null to stop. */
  onPoint: (moment: Pointed | null) => void;
  cites: Cite[];
}

/** What a sentence rests on. Each goes to its moment. */
export default function Cites({ incident, watching, onPoint, cites }: CitesProps) {
  const { events, pictures } = incident;
  const numbers = eventNumbers(events);
  const point = (moment: Pointed) => ({ onPointerEnter: () => onPoint(moment), onPointerLeave: () => onPoint(null), onFocus: () => onPoint(moment), onBlur: () => onPoint(null) });
  const buttons = cites.map((cite) => {
    if ("event" in cite) {
      const event = events[cite.event];
      return (
        event && (
          <button key={`event-${cite.event}`} type="button" className="cite is-event" aria-pressed={watching.event === cite.event} {...point({ at: event.at, picture: undefined })} onClick={() => watching.showEvent(cite.event)}>
            Event {numbers[cite.event]}{" "}
            <small>
              {event.what}
              {event.camera && `, ${cameraLabel(event.camera)}`}
            </small>
          </button>
        )
      );
    }
    const place = pictures.findIndex(({ token }) => token === cite.picture);
    const picture = pictures[place];
    return (
      picture && (
        <button key={cite.picture} type="button" className="cite" aria-pressed={!watching.clip && watching.picture === picture} {...point({ at: picture.at, picture })} onClick={() => watching.showPicture(cite.picture)}>
          <img src={pictureAddress(incident.id, picture.token)} alt="" loading="lazy" />
          Picture {place + 1}
        </button>
      )
    );
  });
  return buttons.some(Boolean) && <span className="cites">{buttons}</span>;
}
