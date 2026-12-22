import type { IncidentDetail } from "../app/api";
import { cameraLabel } from "../app/frigate";
import Icon from "./Icon";
import { eventNumbers } from "./incidentData";
import { stops } from "./lanes";
import { Threat } from "./Threat";
import { exactClock, lasting } from "./times";
import type { Watching } from "./watching";

/** The most the lanes can be widened. */
export const MOST_ZOOM = 16;

/** The time of the moment, and what the viewer shows of it. */
export function Readout({ incident, watching, now }: { incident: IncidentDetail; watching: Watching; now: number }) {
  const { look, picture, clip, latest } = watching;
  let text = "";
  if (clip) text = `Clip: ${cameraLabel(clip.event.camera)}`;
  else if (picture) {
    const away = Math.round(picture.at - look.at);
    text = `Picture ${incident.pictures.indexOf(picture) + 1} of ${incident.pictures.length}: ${cameraLabel(picture.camera)}`;
    if (away !== 0) text += `, ${lasting(Math.abs(away))} ${away > 0 ? "later" : "earlier"}`;
    else if (incident.ended === null && latest) text += `, ${lasting(now - picture.at)} ago`;
  }
  return (
    <>
      <b className="moment">{exactClock(look.at)}</b> <span className="moment-what">{text}</span>
    </>
  );
}

/** What the AI had said by the moment. */
export function Then({ incident, at }: { incident: IncidentDetail; at: number }) {
  if (incident.assessments.length === 0) return null;
  const said = incident.assessments.findLast((assessment) => assessment.at <= at);
  return (
    <>
      <span>The AI then:</span> {said?.threat ? <Threat threat={said.threat} /> : <span>{said ? "no answer" : "nothing yet"}</span>}
    </>
  );
}

interface TransportProps {
  incident: IncidentDetail;
  watching: Watching;
  now: number;
  /** A phone has the time and the words under its picture, and no room to zoom. */
  narrow: boolean;
  zoom: number;
  onZoom: (zoom: number) => void;
  /** Whether quiet time is folded, or null when there is none to fold. */
  folded: boolean | null;
  onFold: () => void;
}

/** What moves the playhead: steps, clips, and how wide time is drawn. */
export default function Transport({ incident, watching, now, narrow, zoom, onZoom, folded, onFold }: TransportProps) {
  const { playable, playing, clip, through, speed } = watching;
  const clips = incident.events.filter((event) => event.camera).length;
  const event = playable === null ? null : incident.events[playable];
  const steps = stops(incident).length > 1;
  return (
    <div className="transport">
      <div className="transport-keys">
        {steps && (
          <button type="button" className="browser-button is-square" aria-label="Previous picture or event" onClick={() => watching.step(-1)}>
            <Icon name="previous" />
          </button>
        )}
        {event && playable !== null && (
          <button type="button" className="browser-button is-primary" aria-label={playing ? "Pause" : `Play clip of event ${eventNumbers(incident.events)[playable]}, ${cameraLabel(event.camera)}`} onClick={watching.toggle}>
            <Icon name={playing ? "pause" : "play"} />
            {playing ? "Pause" : clip ? "Play" : "Play clip"}
          </button>
        )}
        {steps && (
          <button type="button" className="browser-button is-square" aria-label="Next picture or event" onClick={() => watching.step(1)}>
            <Icon name="next" />
          </button>
        )}
        {clips > 1 && (
          <button type="button" className="browser-button transport-through" onClick={watching.playAll}>
            <Icon name={through ? "stop" : "through"} />
            {through ? "Stop" : "Play through"}
          </button>
        )}
        {clips > 0 && (
          <button type="button" className="browser-button is-square transport-speed" aria-label={`Speed, ${speed} times`} onClick={watching.faster}>
            {speed}×
          </button>
        )}
      </div>
      {!narrow && (
        <>
          <p className="transport-readout">
            <Readout incident={incident} watching={watching} now={now} />
          </p>
          <p className="then">
            <Then incident={incident} at={watching.look.at} />
          </p>
          <div className="transport-zoom">
            {folded !== null && (
              <button type="button" className="browser-button" onClick={onFold}>
                {folded ? "Show quiet time" : "Hide quiet time"}
              </button>
            )}
            <button type="button" className="browser-button is-square" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => onZoom(zoom / 2)}>
              <Icon name="minus" />
            </button>
            <button type="button" className="browser-button is-square" aria-label="Zoom in" disabled={zoom >= MOST_ZOOM} onClick={() => onZoom(zoom * 2)}>
              <Icon name="plus" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
