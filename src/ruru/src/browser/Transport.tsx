import type { IncidentDetail } from "../app/api";
import { cameraLabel } from "../app/frigate";
import Icon from "./Icon";
import { eventNumbers } from "./incidentData";
import { stops } from "./lanes";
import { Threat } from "./Threat";
import { exactClock, lasting } from "../app/times";
import type { Watching } from "./watching";

export const MOST_ZOOM = 16;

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

export function Then({ incident, at }: { incident: IncidentDetail; at: number }) {
  if (incident.assessments.length === 0) return null;
  const said = incident.assessments.findLast((assessment) => assessment.at <= at);
  return (
    <>
      <span>The AI then:</span> {said?.threat ? <Threat threat={said.threat} /> : <span>{said ? "no answer" : "nothing yet"}</span>}
    </>
  );
}

function PlayKey({ incident, watching, words = true }: { incident: IncidentDetail; watching: Watching; words?: boolean }) {
  const { playable, playing, clip } = watching;
  if (playable === null) return null;
  const event = incident.events[playable];
  if (!event) return null;
  const label = playing ? "Pause" : `Play clip of event ${eventNumbers(incident.events)[playable]}, ${cameraLabel(event.camera)}`;
  return (
    <button type="button" className={`browser-button${words ? " transport-play" : " is-square"}`} aria-label={label} title={words ? "Space" : undefined} aria-keyshortcuts="Space K" onClick={watching.toggle}>
      <Icon name={playing ? "pause" : "play"} />
      {words && <span>{playing ? "Pause" : clip ? "Play" : "Play clip"}</span>}
    </button>
  );
}

function StepKey({ incident, watching, direction }: { incident: IncidentDetail; watching: Watching; direction: 1 | -1 }) {
  if (stops(incident).length < 2) return null;
  const back = direction < 0;
  return (
    <button
      type="button"
      className="browser-button is-square"
      aria-label={back ? "Previous picture or event" : "Next picture or event"}
      title={back ? "Left arrow. With Shift, one second back" : "Right arrow. With Shift, one second on"}
      aria-keyshortcuts={back ? "ArrowLeft" : "ArrowRight"}
      onClick={() => watching.step(direction)}
    >
      <Icon name={back ? "previous" : "next"} />
    </button>
  );
}

interface StripProps {
  incident: IncidentDetail;
  watching: Watching;
  now: number;
  narrow: boolean;
}

export function Strip({ incident, watching, now, narrow }: StripProps) {
  return (
    <div className="strip">
      <p className="strip-readout">
        <Readout incident={incident} watching={watching} now={now} />
      </p>
      {narrow && (
        <div className="strip-keys">
          <StepKey incident={incident} watching={watching} direction={-1} />
          <PlayKey incident={incident} watching={watching} words={false} />
          <StepKey incident={incident} watching={watching} direction={1} />
        </div>
      )}
      <p className="then">
        <Then incident={incident} at={watching.look.at} />
      </p>
    </div>
  );
}

export interface Zooming {
  zoom: number;
  onZoom: (zoom: number) => void;
  folded: boolean | null;
  onFold: () => void;
}

interface TransportProps {
  incident: IncidentDetail;
  watching: Watching;
  narrow: boolean;
  zooming: Zooming | null;
}

export default function Transport({ incident, watching, narrow, zooming }: TransportProps) {
  const { through, speed } = watching;
  const clips = incident.events.filter((event) => event.camera).length;
  return (
    <div className="transport">
      <div className="transport-keys">
        {!narrow && (
          <>
            <StepKey incident={incident} watching={watching} direction={-1} />
            <PlayKey incident={incident} watching={watching} />
            <StepKey incident={incident} watching={watching} direction={1} />
          </>
        )}
        {clips > 1 && (
          <button type="button" className="browser-button transport-through" aria-label={through ? "Stop" : "Play through"} title="Play every clip, one after another" onClick={watching.playAll}>
            <Icon name={through ? "stop" : "through"} />
            <span>{through ? "Stop" : "Play through"}</span>
          </button>
        )}
        {clips > 0 && (
          <button type="button" className="browser-button is-square transport-speed" aria-label={`Speed, ${speed} times`} onClick={watching.faster}>
            {speed}×
          </button>
        )}
      </div>
      {zooming ? (
        <div className="transport-zoom">
          {zooming.folded !== null && (
            <button type="button" className="browser-button" onClick={zooming.onFold}>
              {zooming.folded ? "Show quiet time" : "Hide quiet time"}
            </button>
          )}
          <button type="button" className="browser-button is-square" aria-label="Zoom out" disabled={zooming.zoom <= 1} onClick={() => zooming.onZoom(zooming.zoom / 2)}>
            <Icon name="minus" />
          </button>
          <button type="button" className="browser-button is-square" aria-label="Zoom in" disabled={zooming.zoom >= MOST_ZOOM} onClick={() => zooming.onZoom(zooming.zoom * 2)}>
            <Icon name="plus" />
          </button>
        </div>
      ) : (
        <p className="then">
          <Then incident={incident} at={watching.look.at} />
        </p>
      )}
    </div>
  );
}
