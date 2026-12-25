import "./sources.css";
import { useEffect, useState, type FocusEvent, type PointerEvent } from "react";
import type { Cite, IncidentDetail, IncidentPicture } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import Icon from "../../ui/Icon";
import { eventNumbers, pictureAddress } from "../incidentData";

const PEEK = 212;
const EDGE = 8;
const ABOVE = 180;

interface SourcesProps {
  detail: IncidentDetail;
  cites: Cite[];
  onPicture: (token: string) => void;
  onEvent: (index: number) => void;
}

interface Source {
  key: string;
  kind: "picture" | "event";
  number: number;
  label: string;
  where: string;
  picture: IncidentPicture | undefined;
  show: () => void;
}

function closest(pictures: IncidentPicture[], at: number, camera: string): IncidentPicture | undefined {
  const own = pictures.filter((picture) => picture.camera === camera);
  return own.sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0];
}

export default function Sources({ detail, cites, onPicture, onEvent }: SourcesProps) {
  const { events, pictures } = detail;
  const [peek, setPeek] = useState<{ source: Source; x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    if (!peek) return;
    const hide = () => setPeek(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [peek]);
  const numbers = eventNumbers(events);
  const sources = cites.flatMap((cite): Source[] => {
    if ("event" in cite) {
      const event = events[cite.event];
      if (!event) return [];
      const what = `${event.what}${event.camera && `, ${cameraLabel(event.camera)}`}`;
      return [{ key: `event-${cite.event}`, kind: "event", number: numbers[cite.event], label: `Event ${numbers[cite.event]}: ${what}`, where: exactClock(event.at), picture: closest(pictures, event.at, event.camera), show: () => onEvent(cite.event) }];
    }
    const place = pictures.findIndex(({ token }) => token === cite.picture);
    const picture = pictures[place];
    if (!picture) return [];
    return [{ key: cite.picture, kind: "picture", number: place + 1, label: `Picture ${place + 1}`, where: `${exactClock(picture.at)}, ${cameraLabel(picture.camera)}`, picture, show: () => onPicture(cite.picture) }];
  });
  if (sources.length === 0) return null;
  const open = (source: Source, target: Element) => {
    const { left, top, bottom, width } = target.getBoundingClientRect();
    const half = PEEK / 2 + EDGE;
    const below = top < ABOVE;
    setPeek({ source, x: Math.min(Math.max(left + width / 2, half), Math.max(half, window.innerWidth - half)), y: below ? bottom : top, below });
  };
  const close = () => setPeek(null);
  return (
    <span className="sources">
      {sources.map((source) => (
        <button
          key={source.key}
          type="button"
          className="sources-one number"
          aria-label={`${source.label}, ${source.where}`}
          onPointerEnter={(event: PointerEvent) => event.pointerType !== "touch" && open(source, event.currentTarget)}
          onPointerLeave={close}
          onFocus={(event: FocusEvent) => event.currentTarget.matches(":focus-visible") && open(source, event.currentTarget)}
          onBlur={close}
          onClick={() => {
            close();
            source.show();
          }}
        >
          <Icon name={source.kind === "picture" ? "picture" : "flag"} />
          {source.number}
        </button>
      ))}
      {peek && (
        <span className={peek.below ? "sources-peek is-below" : "sources-peek"} style={{ left: peek.x, top: peek.y }} aria-hidden="true">
          {peek.source.picture && <img src={pictureAddress(detail.id, peek.source.picture.token)} alt="" />}
          <b>{peek.source.label}</b>
          <span className="number">{peek.source.where}</span>
        </span>
      )}
    </span>
  );
}
