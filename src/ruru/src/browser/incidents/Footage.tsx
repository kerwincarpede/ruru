import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AiCut, Footage as Film, Video } from "../../app/api";
import { fileReady } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock, lasting } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import Switch from "../../ui/Switch";
import { WorkingDot } from "../../ui/Working";
import { keepCut, keepSkip, keptCut, keptSkip } from "../details/kept";
import { useVisit } from "../history";
import { useKeys } from "../keys";
import { useLayout } from "../layout";
import { busyReel } from "./busy";
import { camerasAt, footageAddress, marksOf, originalAddress, reelOfFootage, sceneAt, shows, timeOf, type Spot } from "./footage";
import PlayBar from "./PlayBar";
import { jumpFrom, quietOf, stepOver, type Stretch } from "./quiet";
import { leadOf, realAt, tilesAt, timeAt } from "./reel";
import { useCalm } from "./useCalm";
import { useLarger } from "./useLarger";
import { usePlayKeys } from "./usePlayKeys";
import { useWallClock } from "./useWallClock";
import WallGrid from "./WallGrid";

const SOON = 8;

interface FootageProps {
  id: string;
  footage: Film;
  edit: AiCut | null;
  video: Video | null;
  alarms: number[];
  start: Spot | null;
  speed: number;
  onSpeed: (speed: number) => void;
  onShown: (spot: Spot) => void;
}

const ALL: Stretch[] = [];

interface TapeProps {
  camera: string;
  src: string;
  keep: (key: string, video: HTMLVideoElement | null) => void;
  onReady: () => void;
  onError: () => void;
}

function Tape({ camera, src, keep, onReady, onError }: TapeProps) {
  const video = useCallback((element: HTMLVideoElement | null) => keep(camera, element), [camera, keep]);
  return <video ref={video} src={src} aria-label={`Footage from ${cameraLabel(camera)}`} preload="auto" muted playsInline onLoadedData={onReady} onError={onError} />;
}

export default function Footage({ id, footage, edit, video: making, alarms, start, speed, onSpeed, onShown }: FootageProps) {
  const { report: covered } = useVisit();
  const { root, larger, over, toggle: enlarge } = useLarger();
  const [film, setFilm] = useState(footage);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(true);
  const [skips, setSkips] = useState(keptSkip);
  const [large, setLarge] = useState<string | null | undefined>(start?.camera || undefined);
  const [held, setHeld] = useState<Spot | null>(start);
  const [chosen, setChosen] = useState<number | null>(start?.at ?? null);
  const whole = useMemo(() => reelOfFootage(id, film), [id, film]);
  const short = useMemo(() => {
    const reel = edit && reelOfFootage(id, film, edit);
    return reel && reel.length > 0 ? reel : null;
  }, [id, film, edit]);
  const [cuts, setCuts] = useState(() => keptCut() && (start === null || (short !== null && shows(short, start))));
  const cut = cuts && short ? edit : null;
  const busy = useMemo(() => busyReel(whole, film, held), [whole, film, held]);
  const reel = cut && short ? short : busy;
  const { length } = reel;
  const newer = footage.number !== film.number;
  const quiet = useMemo(() => (cut ? ALL : quietOf(whole, film, alarms)), [cut, whole, film, alarms]);
  const skipped = skips ? quiet : ALL;

  const { time: now, playing, go, aim, seek, toggle, keep } = useWallClock({
    reel,
    speed,
    first: () => ({ time: start ? timeOf(reel, start) : 0, playing: !covered }),
    jump: (time) => jumpFrom(skipped, time, chosen === null ? null : timeAt(reel, chosen)),
  });
  const { calm, wake, woke } = useCalm(useLayout().layout === "phone" && playing && !waiting && failure === null);

  const active = camerasAt(reel, now);
  const wall = active.length > 1;
  const at = realAt(reel, now);
  const second = Math.floor(at);

  const renew = () => {
    setFailure(null);
    setFilm(footage);
  };
  const move = (to: number) => {
    setChosen(realAt(reel, Math.max(0, Math.min(to, length))));
    seek(to);
    if (newer) renew();
  };
  const press = () => {
    if (!playing && now >= length) setChosen(null);
    toggle();
  };
  const failed = () => {
    if (newer) return renew();
    fileReady(footageAddress(id, film)).then(
      () => setFailure("This browser can’t play the footage."),
      (error: unknown) => setFailure(message(error)),
    );
  };
  const visit = (spot: Spot) => {
    const visible = active.some((piece) => piece.camera === spot.camera);
    if (spot.camera && spot.at === second && (visible || !cut)) {
      setLarge(spot.camera);
      if (!wall || !visible) setHeld(spot);
      if (!visible) setChosen(spot.at);
      return;
    }
    const leaves = cut !== null && short !== null && !shows(short, spot);
    if (leaves) setCuts(false);
    if (spot.camera) setLarge(spot.camera);
    setHeld(spot);
    setChosen(spot.at);
    aim((to) => timeOf(to, spot), leaves || newer);
    renew();
  };

  const latest = useRef({ renew, visit, pause: () => {} });
  useEffect(() => {
    latest.current = { renew, visit, pause: () => go(now, false) };
  });
  const stuck = newer && (!playing || failure !== null);
  useEffect(() => {
    if (stuck) latest.current.renew();
  }, [stuck]);
  const first = useRef({ start, edited: edit?.at });
  useEffect(() => {
    if (first.current.start === start) return;
    first.current.start = start;
    if (start) latest.current.visit(start);
  }, [start]);
  const edited = edit?.at;
  useEffect(() => {
    if (first.current.edited === edited) return;
    first.current.edited = edited;
    setCuts(keptCut());
  }, [edited]);
  useEffect(() => {
    if (covered) latest.current.pause();
  }, [covered]);

  const lead = leadOf(active);
  const wanted = large === undefined || (large !== null && !active.some(({ camera }) => camera === large)) ? lead : large;
  const big = wall ? wanted : null;
  const camera = big ?? active[0]?.camera ?? "";
  useEffect(() => onShown({ at: second, camera }), [second, camera, onShown]);

  usePlayKeys({ now, length, onToggle: press, onSeek: move, onStep: (by) => move(stepOver(skipped, now, by)), on: !covered });
  useKeys({ f: enlarge }, { on: !covered });
  useKeys({ Escape: enlarge }, { on: larger && !covered });

  const marks = useMemo(() => marksOf(reel, film.triggers, cut), [reel, film, cut]);
  const name = cameraLabel(camera);
  const original = wall && !big ? null : originalAddress(id, film, reel, now, camera);
  const why = cut && sceneAt(cut, at)?.why;
  const classes = ["clip", wall && "is-wall", waiting && "is-waiting", over && "is-over", calm && "is-calm"].filter(Boolean).join(" ");
  return (
    <div ref={root} className={classes} role="group" aria-label="Footage" onPointerDownCapture={wake} onClickCapture={(click) => woke() && click.stopPropagation()} onPointerDown={(down) => down.stopPropagation()} onDoubleClick={(click) => click.stopPropagation()}>
      {failure === null ? (
        <WallGrid tiles={tilesAt(reel, now, SOON * speed)} large={big} onLarge={setLarge} onAlone={press}>
          {({ piece }) => <Tape key={attempt} camera={piece.camera} src={piece.address} keep={keep} onReady={() => setWaiting(false)} onError={failed} />}
        </WallGrid>
      ) : (
        <div className="clip-state">
          <p role="alert">{failure}</p>
          <Button
            onClick={() => {
              setFailure(null);
              setAttempt(attempt + 1);
              go(now, true);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      <div className="clip-top">
        {failure === null && (short || quiet.length > 0) && (
          <div className="clip-ways">
            {short && (
              <div className="clip-way" title={`${lasting(short.length)} of ${lasting(whole.length)}, chosen by ${edit?.model}`}>
                <span aria-hidden="true">AI cut</span>
                <Switch
                  label="AI cut"
                  checked={cut !== null}
                  onChange={(on) => {
                    keepCut(on);
                    setChosen(null);
                    setHeld(null);
                    setLarge(undefined);
                    setCuts(on);
                  }}
                />
              </div>
            )}
            {quiet.length > 0 && (
              <div className="clip-way" title={`${lasting(quiet.reduce((sum, { from, to }) => sum + to - from, 0))} in which Frigate tracked nothing`}>
                <span aria-hidden="true">
                  Skip quiet<span className="clip-skip-parts"> parts</span>
                </span>
                <Switch
                  label="Skip quiet parts"
                  checked={skips}
                  onChange={(on) => {
                    setChosen(null);
                    keepSkip(on);
                    setSkips(on);
                  }}
                />
              </div>
            )}
          </div>
        )}
        <div className="clip-what is-footage">
          <Name>{wall && !big ? `${active.length} cameras` : name}</Name>
          {making === "making" && (
            <small>
              <WorkingDot />
              Still being made
            </small>
          )}
          {(making === "partial" || (film.missing && making !== "making")) && <small title="Frigate did not have all the recordings">Parts missing</small>}
          {film.cut && <small title="Ruru keeps at most 5 minutes at a time from one camera, and 20 minutes in all">Cut short</small>}
          {original && (
            <a href={original} target="_blank" rel="noreferrer" aria-label={`Original clip from ${name}`} title="Open the original clip from Frigate">
              Original
              <Icon name="expand" />
            </a>
          )}
        </div>
      </div>
      {failure === null && why && <p className="clip-why">{why}</p>}
      {failure === null && (
        <PlayBar what="footage" playing={playing} now={now} length={length} at={exactClock(at)} speed={speed} marks={marks} skipped={skipped} onToggle={press} onSeek={move} onSpeed={onSpeed}>
          <IconButton icon="full-screen" label="Larger" hint={larger ? "Make the footage smaller (F)" : "Make the footage larger (F)"} kind="flat" pressed={larger} onClick={enlarge} />
        </PlayBar>
      )}
    </div>
  );
}
