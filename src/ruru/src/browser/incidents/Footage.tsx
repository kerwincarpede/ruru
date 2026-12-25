import { useEffect, useMemo, useRef, useState } from "react";
import type { Footage as Film } from "../../app/api";
import { fileReady } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { useVisit } from "../history";
import { useKeys } from "../keys";
import { footageAddress, lengthOf, marksOf, originalAddress, pieceAt, spotAt, timeOf, type Spot } from "./footage";
import PlayBar from "./PlayBar";
import { between } from "./timeline";
import { useLarger } from "./useLarger";
import { usePlayKeys } from "./usePlayKeys";

interface FootageProps {
  id: string;
  footage: Film;
  start: Spot | null;
  speed: number;
  onSpeed: (speed: number) => void;
  onShown: (spot: Spot) => void;
}

export default function Footage({ id, footage, start, speed, onSpeed, onShown }: FootageProps) {
  const { report: covered } = useVisit();
  const { root, larger, over, toggle: enlarge } = useLarger();
  const [film, setFilm] = useState(footage);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [now, setNow] = useState(() => (start ? timeOf(footage, start) : 0));
  const video = useRef<HTMLVideoElement>(null);
  const next = useRef<{ to: number; plays: boolean } | null>({ to: now, plays: true });
  const length = lengthOf(film);
  const newer = footage.number !== film.number;

  const play = () => void video.current?.play()?.catch(() => setPlaying(false));
  const move = (to: number, plays: boolean) => {
    const element = video.current;
    setNow(to);
    if (!element || element.readyState < HTMLMediaElement.HAVE_METADATA) {
      next.current = { to, plays };
      return;
    }
    element.currentTime = to;
    if (plays && element.paused) play();
  };
  const renew = (spot: Spot, plays: boolean) => {
    const to = timeOf(footage, spot);
    if (!newer && failure === null) return move(to, plays);
    next.current = { to, plays };
    setFailure(null);
    setFilm(footage);
    setNow(to);
  };
  const seek = (to: number) => {
    const time = between(to, 0, length);
    if (newer) renew(spotAt(film, time), playing);
    else move(time, playing);
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (!element.paused) return element.pause();
    if (element.ended) move(0, true);
    else play();
  };
  const loaded = () => {
    const wanted = next.current;
    next.current = null;
    if (!wanted || !video.current) return;
    video.current.playbackRate = speed;
    move(wanted.to, wanted.plays && !covered);
    if (covered) setPlaying(false);
  };
  const failed = () => {
    if (newer) return renew(spotAt(film, now), playing);
    fileReady(footageAddress(id, film)).then(
      () => setFailure("This browser can’t play the footage."),
      (error: unknown) => setFailure(message(error)),
    );
  };

  const latest = useRef({ move, renew });
  useEffect(() => {
    latest.current = { move, renew };
  });
  const ended = !playing && now >= length;
  const stuck = newer && (!playing || failure !== null);
  useEffect(() => {
    if (stuck) latest.current.renew(spotAt(film, now), ended || failure !== null);
  }, [stuck, film, now, ended, failure]);

  const first = useRef(start);
  useEffect(() => {
    if (first.current === start) return;
    first.current = start;
    if (start) latest.current.renew(start, true);
  }, [start]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => {
    if (covered) video.current?.pause();
  }, [covered]);
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function follow() {
      if (next.current === null && video.current) setNow(video.current.currentTime);
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const spot = spotAt(film, now);
  const second = Math.floor(spot.at);
  useEffect(() => onShown({ at: second, camera: spot.camera }), [second, spot.camera, onShown]);

  usePlayKeys({ now, length, onToggle: toggle, onSeek: seek, on: !covered });
  useKeys({ f: enlarge }, { on: !covered });
  useKeys({ Escape: enlarge }, { on: larger && !covered });

  const marks = useMemo(() => marksOf(film), [film]);
  const camera = cameraLabel(spot.camera);
  return (
    <div ref={root} className={["clip", waiting && "is-waiting", over && "is-over"].filter(Boolean).join(" ")} role="group" aria-label="Footage" onPointerDown={(down) => down.stopPropagation()} onDoubleClick={(click) => click.stopPropagation()}>
      {failure === null ? (
        <video
          key={attempt}
          ref={video}
          src={footageAddress(id, film)}
          aria-label="Footage of the incident"
          preload="auto"
          muted
          playsInline
          onClick={toggle}
          onLoadedMetadata={loaded}
          onLoadedData={() => setWaiting(false)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setNow(length);
            setPlaying(false);
          }}
          onError={failed}
        />
      ) : (
        <div className="clip-state">
          <p role="alert">{failure}</p>
          <Button
            onClick={() => {
              next.current = { to: now, plays: true };
              setFailure(null);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      <div className="clip-what is-footage">
        <Name>{camera}</Name>
        {film.cut && <small title="Ruru keeps at most 20 minutes">Cut short</small>}
        <a href={originalAddress(id, pieceAt(film, now))} target="_blank" rel="noreferrer" aria-label={`Original clip from ${camera}`} title="Open the original clip from Frigate">
          Original
          <Icon name="expand" />
        </a>
      </div>
      {failure === null && (
        <PlayBar what="footage" playing={playing} now={now} length={length} at={exactClock(spot.at)} speed={speed} marks={marks} onToggle={toggle} onSeek={seek} onSpeed={onSpeed}>
          <IconButton icon="full-screen" label="Larger" hint={larger ? "Make the footage smaller (F)" : "Make the footage larger (F)"} kind="flat" pressed={larger} onClick={enlarge} />
        </PlayBar>
      )}
    </div>
  );
}
