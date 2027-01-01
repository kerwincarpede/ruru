import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import Icon from "../../ui/Icon";
import { showMessage } from "../../ui/message";
import Name from "../../ui/Name";
import { rang } from "../cause";
import { useVisit } from "../history";
import { clipsAfter, clipsAhead, clipsOf } from "../incidentData";
import { useKeys } from "../keys";
import Clip from "./Clip";
import ClipWall from "./ClipWall";
import { toggleFullScreen } from "./fullScreen";
import Footage from "./Footage";
import { eventAt } from "./moments";
import { pictureKey, pictures } from "./pictures";
import { createScreen, type Screen } from "./screen";
import { useHands } from "./useHands";
import { usePlace, usePlaceActions, usePlaceStore } from "./usePlace";
import VideoNote from "./VideoNote";
import { CLOSER, type Size } from "./zoom";

const WIDEST: Size = { width: 16, height: 9 };

function useFailed(key: string | null): boolean {
  const subscribe = useCallback((listener: () => void) => (key === null ? () => {} : pictures.subscribe(key, listener)), [key]);
  return useSyncExternalStore(subscribe, () => {
    if (key === null) return false;
    const { full, small, failed } = pictures.seen(key);
    return failed && !full && !small;
  });
}

function Clips() {
  const { clip, played, detail, through, wall, footage } = usePlace();
  const store = usePlaceStore();
  const { showClip, goThrough, showWall, tellWall, tellWatched } = usePlaceActions();
  const [speed, setSpeed] = useState(1);
  const clips = useMemo(() => (detail ? clipsOf(detail) : []), [detail]);
  const alarms = useMemo(() => (detail ? detail.alarms.map(({ at }) => at) : []), [detail]);
  const ahead = useMemo(() => (detail && through && played ? clipsAhead(detail, played) : []), [detail, through, played]);
  const follows = detail !== null && played !== null && clipsAfter(detail, played).length > 0;
  const close = useCallback(() => showClip(null), [showClip]);
  const next = useCallback(() => {
    const { detail: shown, played: last } = store.now();
    if (shown && last) showClip(shown.events[clipsAfter(shown, last)[0]] ?? null);
  }, [store, showClip]);
  const closeWall = useCallback(() => showWall(null), [showWall]);
  if (detail && wall) return <ClipWall key={detail.id} detail={detail} start={wall.start} speed={speed} onSpeed={setSpeed} onShown={tellWall} onClose={closeWall} />;
  if (detail?.footage && footage) return <Footage key={detail.id} id={detail.id} footage={detail.footage} edit={detail.edit} video={detail.ended === null ? null : detail.video} alarms={alarms} start={footage.start} speed={speed} onSpeed={setSpeed} onShown={tellWatched} />;
  if (!detail || clip === null || !played) return null;
  return (
    <Clip
      key={`${detail.id} ${played.at} ${played.until} ${played.camera}`}
      id={detail.id}
      event={played}
      what={detail.events[clip]?.what ?? played.what}
      ended={detail.ended}
      count={{ place: clips.indexOf(clip), of: clips.length }}
      through={through}
      speed={speed}
      onSpeed={setSpeed}
      ahead={ahead}
      onThrough={goThrough}
      onNext={follows ? next : null}
      onClose={close}
    />
  );
}

export default function Stage() {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ambient = useRef<HTMLCanvasElement>(null);
  const screen = useRef<Screen>(null);
  const store = usePlaceStore();
  const actions = usePlaceActions();
  const { item, detail, shot, poster, moment, cameras, live, following, clip, wall, footage } = usePlace();
  const { report } = useVisit();
  const covered = clip !== null || wall !== null || footage !== null;
  const id = item?.id ?? null;
  const camera = shot?.camera ?? null;

  useEffect(() => {
    if (!root.current || !canvas.current || !ambient.current) return;
    const box = root.current;
    const made = createScreen(box, canvas.current, ambient.current);
    screen.current = made;
    const show = () => {
      const { item: one, poster: token } = store.now();
      made.show(one && token ? pictureKey(one.id, token) : null);
    };
    const fit = () => made.fit({ width: box.clientWidth, height: box.clientHeight });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    sizes?.observe(box);
    fit();
    show();
    const stop = store.subscribe(show);
    return () => {
      stop();
      sizes?.disconnect();
      made.stop();
    };
  }, [store]);

  const size = useCallback(() => screen.current?.size() ?? WIDEST, []);
  const zoom = useHands(root, canvas, { actions, picture: size });
  useEffect(() => zoom.current.whole(), [zoom, id, camera]);
  useKeys({ "+": () => zoom.current.by(CLOSER / 1.5), "=": () => zoom.current.by(CLOSER / 1.5), "-": () => zoom.current.by(1.5 / CLOSER), "0": () => zoom.current.whole(), f: toggleFullScreen }, { on: !covered && !report });

  const key = id && poster ? pictureKey(id, poster) : null;
  const failed = useFailed(key);
  const event = detail && shot ? eventAt(detail.events, shot) : null;
  const seen = event === null ? null : (detail?.events[event] ?? null);
  const empty = key === null && detail !== null;
  const named = camera !== null && (detail !== null || poster === null);
  const pick = (value: string) => {
    if (!actions.pick(value)) showMessage(`No picture from ${cameraLabel(value)}`);
  };
  const classes = ["stage", empty && "is-empty", failed && "is-failed", covered && "is-clip", cameras.length > 1 && "has-cameras"].filter(Boolean).join(" ");
  return (
    <div ref={root} className={classes}>
      <canvas ref={ambient} className="stage-ambient" width={32} height={18} aria-hidden="true" />
      <canvas ref={canvas} className="stage-picture" role="img" aria-label={named && moment ? `${cameraLabel(camera)} at ${exactClock(moment.at)}` : (item?.title ?? "")} width={16} height={9} hidden={key === null} />
      {(empty || failed) && (
        <div className="stage-none">
          <Icon name="no-picture" />
          {empty ? "No picture saved" : "This picture can’t be shown"}
        </div>
      )}
      {named && !empty && (
        <div className="stage-pill is-camera">
          <Icon name="camera" />
          <Name>{cameraLabel(camera)}</Name>
          {cameras.length > 1 && (
            <>
              <select aria-label="Camera" value={camera} onChange={(change) => pick(change.target.value)}>
                {cameras.map((one) => (
                  <option key={one} value={one}>
                    {cameraLabel(one)}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" />
            </>
          )}
        </div>
      )}
      {named && !empty && moment && <div className="stage-pill is-time number">{exactClock(moment.at)}</div>}
      {seen && (
        <button type="button" className="stage-pill is-seen" aria-label={`Watch the clip: ${seen.what}`} title="Watch the clip" onClick={() => actions.showClip(seen)}>
          <Icon name="play" />
          <span>{seen.what}</span>
        </button>
      )}
      {live && !following && (
        <button type="button" className={item && rang(item) ? "stage-pill is-now is-alarm" : "stage-pill is-now"} onClick={actions.follow}>
          Go to now
        </button>
      )}
      {detail && <VideoNote detail={detail} />}
      <Clips />
    </div>
  );
}
