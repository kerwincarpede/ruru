import { useEffect, useRef } from "react";
import { cameraLabel } from "../app/frigate";
import Cites, { type CitesProps } from "./Cites";
import { calm } from "./gaze";
import { CONFIDENCE, eventNumbers, eventText, pictureAddress, timeline, VERDICTS, type Entry } from "./incidentData";
import { eventOf } from "./lanes";
import { Threat } from "./Threat";
import { exactClock, lasting } from "./times";

interface LogProps extends Omit<CitesProps, "cites"> {
  narrow: boolean;
}

/** An event, with the pictures of it and its clip. */
function EventLine({ incident, watching, index }: Pick<LogProps, "incident" | "watching"> & { index: number }) {
  const { events, pictures } = incident;
  const event = events[index];
  const own = pictures.map((picture, place) => ({ picture, place })).filter(({ picture }) => eventOf(events, picture) === index);
  const until = event.until ?? incident.ended;
  return (
    <>
      <p>
        <b>{eventText(event)}</b> {event.camera && <span className="soft">{until === null ? "Still going on" : lasting(until - event.at)}</span>}
      </p>
      {own.length > 0 && (
        <span className="log-pictures">
          {own.map(({ picture, place }) => (
            <button
              key={picture.token}
              type="button"
              aria-label={`Picture ${place + 1}, ${cameraLabel(picture.camera)}, ${exactClock(picture.at)}`}
              aria-pressed={!watching.clip && watching.picture === picture}
              onClick={() => watching.showPicture(picture.token)}
            >
              <img src={pictureAddress(incident.id, picture.token)} alt="" loading="lazy" />
            </button>
          ))}
        </span>
      )}
      {event.camera && (
        <button type="button" className="text-link" aria-label={`Play clip of event ${eventNumbers(events)[index]}`} onClick={() => watching.playEvent(index)}>
          Play clip
        </button>
      )}
    </>
  );
}

function AnswerLine({ index, ...props }: Omit<CitesProps, "cites"> & { index: number }) {
  const { threat, title, seen, why, confidence, model, pictures } = props.incident.assessments[index];
  return (
    <>
      <p className="log-threat">
        <Threat threat={threat} /> {confidence && <span className="soft">{CONFIDENCE[confidence]}</span>}
      </p>
      {title && (
        <p>
          <b>{title}</b>
        </p>
      )}
      <p>
        {seen} {why}
      </p>
      <Cites {...props} cites={pictures.map((picture) => ({ picture }))} />
      {model && <p className="soft">{model}</p>}
    </>
  );
}

/** Everything that happened, in order. The moment the page shows is marked. */
export default function Log({ narrow, ...props }: LogProps) {
  const { incident, watching } = props;
  const { look } = watching;
  const list = useRef<HTMLOListElement>(null);
  const entries = timeline(incident);
  const chosen = look.event ? entries.findIndex(({ kind, index }) => kind === "event" && index === watching.event) : -1;
  const current = chosen >= 0 ? chosen : entries.findLastIndex(({ at }) => at <= look.at + 0.5);
  useEffect(() => {
    // On a phone this would move the page away from under a finger.
    if (!narrow) list.current?.children[current]?.scrollIntoView?.({ block: "nearest", behavior: calm() ? "instant" : "smooth" });
  }, [current, narrow]);
  const line = ({ kind, index }: Entry) => {
    if (kind === "event") return <EventLine incident={incident} watching={watching} index={index} />;
    if (kind === "assessment") return <AnswerLine {...props} index={index} />;
    if (kind === "end") return <p>Nothing new, incident ended</p>;
    return (
      <p>
        You answered: <b>{VERDICTS[incident.responses[index].response].toLowerCase()}</b>
      </p>
    );
  };
  return (
    <ol className="log" ref={list} aria-label="Timeline">
      {entries.map((entry, place) => (
        <li key={`${entry.kind}-${entry.at}-${entry.index}`} className={`is-${entry.kind}${place === current ? " is-current" : ""}`} aria-current={place === current ? "true" : undefined}>
          <button type="button" className="log-time" aria-label={`Go to ${exactClock(entry.at)}`} onClick={() => (entry.kind === "event" ? watching.showEvent(entry.index) : watching.go(entry.at, "step"))}>
            {exactClock(entry.at)}
          </button>
          <div>{line(entry)}</div>
        </li>
      ))}
    </ol>
  );
}
