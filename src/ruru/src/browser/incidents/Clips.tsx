import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { IncidentDetail } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { clock, exactClock } from "../../app/times";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { clipLength, clipsOf, eventKeys } from "../incidentData";
import { iconFor, pictureOf } from "./moments";
import { pictureKey } from "./pictures";
import PlayAll from "./PlayAll";
import Still from "./Still";
import { playLength } from "./timeline";
import { usePlaceActions, usePlacePart } from "./usePlace";

const ONE_ROW = 3;

function List({ detail, clips }: { detail: IncidentDetail; clips: number[] }) {
  const shown = usePlacePart(({ item, clip }) => (item?.id === detail.id ? clip : null));
  const through = usePlacePart((place) => place.through);
  const wall = usePlacePart((place) => (place.item?.id === detail.id ? place.wall : null));
  const { visit, showClip, showWall } = usePlaceActions();
  const first = shown ?? wall?.on[0] ?? null;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (first !== null) list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [first]);
  const across = clips.length <= ONE_ROW ? clips.length : Math.ceil(clips.length / 2);
  const keys = eventKeys(detail.events);
  return (
    <div ref={list} className="clips-list" style={{ "--clips-across": across } as CSSProperties}>
      {clips.map((index) => {
        const event = detail.events[index];
        const { at, until, camera, what } = event;
        const end = until ?? detail.ended;
        const picture = pictureOf(detail, event);
        const on = shown === index || (wall?.on.includes(index) ?? false);
        const press = () => {
          if (wall) return showWall(event);
          if (shown === index) return showClip(null);
          visit(at, camera);
          showClip(event, through);
        };
        return (
          <button key={keys[index]} type="button" aria-pressed={on} aria-label={`${what}, ${cameraLabel(camera)}, ${exactClock(at)}`} title={`${what}, ${cameraLabel(camera)}`} onClick={press}>
            <span className="clips-picture">
              {picture ? <Still picture={pictureKey(detail.id, picture)} /> : <Icon name={iconFor(what)} />}
              <span className="clips-play">
                <Icon name={shown === index ? "close" : "play"} />
              </span>
              {end !== null && <span className="clips-length number">{playLength(clipLength(event, end))}</span>}
            </span>
            <span className="clips-words">
              <Name>{cameraLabel(camera)}</Name>
              <span className="number">{clock(at)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export default function Clips({ gallery = false }: { gallery?: boolean }) {
  const detail = usePlacePart((place) => place.detail);
  const clips = useMemo(() => (detail ? clipsOf(detail) : []), [detail]);
  if (gallery && clips.length === 0) return null;
  return (
    <section className={gallery ? "clips is-gallery" : "clips"} aria-label="Clips">
      {detail && clips.length > 0 && (
        <>
          <div className="clips-head">
            {gallery && <h3>Clips</h3>}
            <PlayAll detail={detail} className="clips-all" />
          </div>
          <List key={detail.id} detail={detail} clips={clips} />
        </>
      )}
      {detail && clips.length === 0 && <p>No clips</p>}
    </section>
  );
}
