import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { askedByAlarm, laterAlarms } from "../cause";
import { live } from "../checks";
import { trackOf } from "./moments";
import { nearest, type Place } from "./place";
import { between } from "./timeline";
import { usePlace, usePlaceActions, usePlaceStore } from "./usePlace";

const percent = (part: number) => `${part * 100}%`;

function Marks({ item, detail, moments, track }: Pick<Place, "detail" | "moments"> & { item: NonNullable<Place["item"]>; track: ReturnType<typeof trackOf> }) {
  const { startedBy, started } = item;
  const asked = askedByAlarm(item) ? [{ name: startedBy.what ?? "Alarm", at: started }] : [];
  const opening = startedBy.kind === "alarm" ? (startedBy.sensors?.length ? startedBy.sensors : [{ name: "Alarm", at: started }]) : asked;
  const trips = [...opening, ...laterAlarms(item).map(({ at, sensors }) => ({ name: sensors?.[0]?.name ?? "Alarm", at }))];
  const end = live(item) ? Infinity : null;
  return (
    <>
      {track.stretches.map(({ quiet, start, width }) => quiet && track.stretches.length > 1 && <span key={`quiet ${start}`} className="track-quiet" style={{ left: percent(start), width: percent(width) }} />)}
      {detail?.events.map(({ at, until, camera }, index) => {
        const from = track.part(at);
        return camera !== "" && <span key={`event ${index}`} className="track-event" style={{ left: percent(from), width: `calc(${percent(track.part(until ?? end ?? at) - from)} - 1px)` }} />;
      })}
      {moments.map(({ at }) => (
        <span key={at} className="track-mark" style={{ left: percent(track.part(at)) }} />
      ))}
      {trips.map(({ name, at }, index) => (
        <span key={`trip ${index}`} className="track-trip" title={name} style={{ left: percent(track.part(at)) }} />
      ))}
    </>
  );
}

export default function Track() {
  const { item, detail, moments, index, shot, playing, footage } = usePlace();
  const { jump, pause, watch } = usePlaceActions();
  const store = usePlaceStore();
  const box = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  const track = useMemo(() => item && trackOf(item, detail), [item, detail]);
  const marks = useMemo(() => item && track && <Marks item={item} detail={detail} moments={moments} track={track} />, [item, detail, moments, track]);
  const film = footage && (footage.now ?? footage.start);
  const at = footage ? film?.at : moments[index]?.at;
  const from = footage ? film?.camera : shot?.camera;
  if (!item || !track) return null;

  const follow = ({ clientX }: { clientX: number }) => {
    const { left, width } = box.current?.getBoundingClientRect() ?? { left: 0, width: 0 };
    if (!width) return;
    const part = between((clientX - left) / width, 0, 1);
    setHeld(part);
    const now = store.now();
    const time = track.at(part);
    if (now.footage) return watch({ at: time, camera: now.footage.now?.camera ?? "" });
    if (now.moments.length > 0 && nearest(now.moments, time) !== now.index) jump(time);
  };
  const grab = (down: ReactPointerEvent<HTMLDivElement>) => {
    if (down.button !== 0) return;
    pause();
    down.currentTarget.setPointerCapture?.(down.pointerId);
    down.currentTarget.focus({ preventScroll: true });
    follow(down);
  };
  const letGo = () => setHeld(null);
  return (
    <div
      ref={box}
      className={["track", held !== null && "is-held", playing && "is-playing"].filter(Boolean).join(" ")}
      role="slider"
      tabIndex={0}
      aria-label="Moment"
      aria-valuemin={1}
      aria-valuemax={Math.max(1, moments.length)}
      aria-valuenow={index + 1}
      aria-valuetext={at === undefined ? (footage ? "Start" : "No pictures") : [exactClock(at), from && cameraLabel(from)].filter(Boolean).join(", ")}
      onPointerDown={grab}
      onPointerMove={(move) => held !== null && follow(move)}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onLostPointerCapture={letGo}
    >
      {marks}
      <span className="track-knob" style={{ left: percent(held ?? track.part(at ?? item.started)) }} />
    </div>
  );
}
