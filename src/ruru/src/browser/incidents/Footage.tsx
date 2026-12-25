import { useEffect, useMemo, useRef, useState } from "react";
import type { Footage as Film, Video } from "../../app/api";
import { fileReady } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock, lasting } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import Switch from "../../ui/Switch";
import { keepSkip, keptSkip } from "../details/kept";
import { useVisit } from "../history";
import { useKeys } from "../keys";
import { useLayout } from "../layout";
import { footageAddress, lengthOf, marksOf, originalAddress, pieceAt, spotAt, timeOf, type Spot } from "./footage";
import PlayBar from "./PlayBar";
import { jumpFrom, quietOf, stepOver, type Stretch } from "./quiet";
import { between } from "./timeline";
import { useCalm } from "./useCalm";
import { useLarger } from "./useLarger";
import { usePlayKeys } from "./usePlayKeys";

interface FootageProps {
  id: string;
  footage: Film;
  video: Video | null;
  alarms: number[];
  start: Spot | null;
  speed: number;
  onSpeed: (speed: number) => void;
  onShown: (spot: Spot) => void;
}

const ALL: Stretch[] = [];

export default function Footage({ id, footage, video: making, alarms, start, speed, onSpeed, onShown }: FootageProps) {
  const { report: covered } = useVisit();
  const { root, larger, over, toggle: enlarge } = useLarger();
  const [film, setFilm] = useState(footage);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [now, setNow] = useState(() => (start ? timeOf(footage, start) : 0));
  const { calm, wake, woke } = useCalm(useLayout().layout === "phone" && playing && !waiting && failure === null);
  const [skips, setSkips] = useState(keptSkip);
  const chosen = useRef(start ? now : null);
  const video = useRef<HTMLVideoElement>(null);
  const next = useRef<{ to: number; plays: boolean } | null>({ to: now, plays: true });
  const length = lengthOf(film);
  const newer = footage.number !== film.number;
  const quiet = useMemo(() => quietOf(film, alarms), [film, alarms]);
  const skipped = skips ? quiet : ALL;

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
  const renew = (spot: Spot, plays: boolean, picked = false) => {
    const to = timeOf(footage, spot);
    if (picked || chosen.current !== null) chosen.current = to;
    if (!newer && failure === null) return move(to, plays);
    next.current = { to, plays };
    setFailure(null);
    setFilm(footage);
    setNow(to);
  };
  const seek = (to: number) => {
    const time = between(to, 0, length);
    chosen.current = time;
    if (newer) renew(spotAt(film, time), playing);
    else move(time, playing);
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (!element.paused) return element.pause();
    if (!element.ended) return play();
    chosen.current = null;
    move(0, true);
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
    if (start) latest.current.renew(start, true, true);
  }, [start]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => {
    if (covered) video.current?.pause();
  }, [covered]);
  const follow = useRef(() => {});
  useEffect(() => {
    follow.current = () => {
      const element = video.current;
      if (next.current !== null || !element) return;
      const to = element.paused ? null : jumpFrom(skipped, element.currentTime, chosen.current);
      if (to !== null) element.currentTime = to;
      if (to === null || to < length) return setNow(element.currentTime);
      element.pause();
      setNow(length);
    };
  });
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function again() {
      follow.current();
      frame = requestAnimationFrame(again);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const spot = spotAt(film, now);
  const second = Math.floor(spot.at);
  useEffect(() => onShown({ at: second, camera: spot.camera }), [second, spot.camera, onShown]);

  usePlayKeys({ now, length, onToggle: toggle, onSeek: seek, onStep: (by) => seek(stepOver(skipped, now, by)), on: !covered });
  useKeys({ f: enlarge }, { on: !covered });
  useKeys({ Escape: enlarge }, { on: larger && !covered });

  const marks = useMemo(() => marksOf(film), [film]);
  const camera = cameraLabel(spot.camera);
  return (
    <div ref={root} className={["clip", waiting && "is-waiting", over && "is-over", calm && "is-calm"].filter(Boolean).join(" ")} role="group" aria-label="Footage" onPointerDownCapture={wake} onPointerDown={(down) => down.stopPropagation()} onDoubleClick={(click) => click.stopPropagation()}>
      {failure === null ? (
        <video
          key={attempt}
          ref={video}
          src={footageAddress(id, film)}
          aria-label="Footage of the incident"
          preload="auto"
          muted
          playsInline
          onClick={() => woke() || toggle()}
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
      <div className="clip-top">
        {quiet.length > 0 && failure === null && (
          <div className="clip-skip" title={`${lasting(quiet.reduce((sum, { from, to }) => sum + to - from, 0))} in which Frigate tracked nothing`}>
            <span aria-hidden="true">
              Skip quiet<span className="clip-skip-parts"> parts</span>
            </span>
            <Switch
              label="Skip quiet parts"
              checked={skips}
              onChange={(on) => {
                chosen.current = null;
                keepSkip(on);
                setSkips(on);
              }}
            />
          </div>
        )}
        <div className="clip-what is-footage">
          <Name>{camera}</Name>
          {making === "making" && <small>Still being made</small>}
          {making === "partial" && <small title="Frigate did not have all the recordings">Parts missing</small>}
          {film.cut && <small title="Ruru keeps at most 20 minutes">Cut short</small>}
          <a href={originalAddress(id, pieceAt(film, now))} target="_blank" rel="noreferrer" aria-label={`Original clip from ${camera}`} title="Open the original clip from Frigate">
            Original
            <Icon name="expand" />
          </a>
        </div>
      </div>
      {failure === null && (
        <PlayBar what="footage" playing={playing} now={now} length={length} at={exactClock(spot.at)} speed={speed} marks={marks} skipped={skipped} onToggle={toggle} onSeek={seek} onSpeed={onSpeed}>
          <IconButton icon="full-screen" label="Larger" hint={larger ? "Make the footage smaller (F)" : "Make the footage larger (F)"} kind="flat" pressed={larger} onClick={enlarge} />
        </PlayBar>
      )}
    </div>
  );
}
