import { useState, type FocusEvent, type PointerEvent } from "react";
import type { Cite, IncidentDetail, IncidentPicture } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { exactClock } from "../app/times";
import { eventNumbers, pictureAddress } from "./incidentData";
import { clamp, nearest, type Pointed } from "./lanes";
import type { Watching } from "./watching";

const PEEK = 212;

export interface CitesProps {
  incident: IncidentDetail;
  watching: Watching;
  onPoint: (moment: Pointed | null) => void;
  cites: Cite[];
}

interface CiteMark {
  key: string;
  kind: "picture" | "event";
  number: number;
  label: string;
  at: number;
  picture: IncidentPicture | undefined;
  on: boolean;
  show: () => void;
}

interface Peek extends Pointed {
  key: string;
  label: string;
  x: number;
  y: number;
}

const DRAWINGS = {
  picture: <path d="M1.500 2.500h11v9h-11zM2 10l3-3 2 2 2.500-3L12.500 9" />,
  event: <path d="M3 13V1.500M3 2.500h8.500L9.500 5.500l2 3H3" />,
};

export default function Cites({ incident, watching, onPoint, cites }: CitesProps) {
  const { events, pictures } = incident;
  const [peek, setPeek] = useState<Peek | null>(null);
  const numbers = eventNumbers(events);

  const marks = cites.flatMap((cite): CiteMark[] => {
    if ("event" in cite) {
      const event = events[cite.event];
      if (!event) return [];
      const what = `${event.what}${event.camera && `, ${cameraLabel(event.camera)}`}`;
      return [{ key: `event-${cite.event}`, kind: "event", number: numbers[cite.event], label: `Event ${numbers[cite.event]} ${what}`, at: event.at, picture: event.camera ? nearest(pictures, event.at, event.camera) : undefined, on: watching.event === cite.event, show: () => watching.showEvent(cite.event) }];
    }
    const place = pictures.findIndex(({ token }) => token === cite.picture);
    const picture = pictures[place];
    if (!picture) return [];
    return [{ key: cite.picture, kind: "picture", number: place + 1, label: `Picture ${place + 1}`, at: picture.at, picture, on: !watching.clip && watching.picture === picture, show: () => watching.showPicture(cite.picture) }];
  });
  if (marks.length === 0) return null;

  const open = (mark: CiteMark, target: Element) => {
    const box = target.getBoundingClientRect();
    onPoint({ at: mark.at, picture: undefined });
    setPeek({ key: mark.key, label: mark.label, at: mark.at, picture: mark.picture, x: clamp(box.x + box.width / 2, PEEK / 2 + 8, Math.max(PEEK / 2 + 8, window.innerWidth - PEEK / 2 - 8)), y: box.y });
  };
  const close = () => {
    onPoint(null);
    setPeek(null);
  };
  return (
    <span className="cites">
      {marks.map((mark) => (
        <button
          key={mark.key}
          type="button"
          className={`cite is-${mark.kind}`}
          aria-label={mark.label}
          aria-pressed={mark.on}
          onPointerEnter={(event: PointerEvent) => event.pointerType !== "touch" && open(mark, event.currentTarget)}
          onPointerLeave={close}
          onFocus={(event: FocusEvent) => event.currentTarget.matches(":focus-visible") && open(mark, event.currentTarget)}
          onBlur={close}
          onClick={() => {
            setPeek(null);
            mark.show();
          }}
        >
          <svg viewBox="0 0 14 14" aria-hidden="true">
            {DRAWINGS[mark.kind]}
          </svg>
          {mark.number}
        </button>
      ))}
      {peek && (
        <span className="cite-peek" style={{ left: peek.x, top: peek.y }} aria-hidden="true">
          {peek.picture && <img src={pictureAddress(incident.id, peek.picture.token)} alt="" />}
          {peek.label}{" "}
          <small>
            {exactClock(peek.at)}
            {peek.key === peek.picture?.token && `, ${cameraLabel(peek.picture.camera)}`}
          </small>
        </span>
      )}
    </span>
  );
}
