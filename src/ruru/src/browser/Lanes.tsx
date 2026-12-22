import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { IncidentDetail } from "../app/api";
import { cameraLabel } from "../app/frigate";
import Eye from "./Eye";
import { some } from "./following";
import { calm, lookAt } from "./gaze";
import { NARROW, useMedia, useWidth } from "./hooks";
import Icon from "./Icon";
import { levelLabel, pictureAddress, VERDICTS } from "./incidentData";
import { clamp, lane, makeScale, nearest, ticks, untilOf, type Pointed, type Scale } from "./lanes";
import { clock, exactClock, lasting, roughly } from "./times";
import type { Watching } from "./watching";

/** Beside the lanes, in pixels: their names, and what is left after them. */
const NAMES = 124;
const AFTER = 28;
/** How many pixels a second takes on a phone, and the widest that gets. */
const PHONE_PACE = 2.6;
const WIDEST = 9000;

const RANKS = { none: 0, low: 1, medium: 2, high: 3 };

/** What an incident's lanes say at a moment. */
interface Marked {
  /** The camera the viewer shows. */
  camera: string | null;
  picture: string | null;
  event: number | null;
  assessment: number;
  /** The cameras with something going on, with spaces between them. */
  live: string;
}

interface RowsProps extends Marked {
  incident: IncidentDetail;
  scale: Scale;
  now: number;
}

const placed = (left: number, width?: number, more: Record<string, number> = {}) => ({ left, width, ...more }) as CSSProperties;

function Track({ kind, name, camera, lines, on, live, children }: { kind: string; name: string; camera?: string; lines?: number; on?: boolean; live?: boolean; children: React.ReactNode }) {
  const className = ["lane", `is-${kind}`, (lines ?? 1) > 1 && "is-stacked", on && "is-shown", live && "is-live"].filter(Boolean).join(" ");
  return (
    <div className={className} data-camera={camera} style={{ "--lines": lines ?? 1 } as CSSProperties}>
      <span className="lane-name">{name && <span>{name}</span>}</span>
      <div className="lane-track">{children}</div>
    </div>
  );
}

/** The AI's lane: how high each answer put the threat, until the next. */
function Assessments({ incident, scale, now, on }: { incident: IncidentDetail; scale: Scale; now: number; on: number }) {
  const { assessments, doing } = incident;
  const asking = doing?.what === "looking" ? doing : null;
  const end = asking?.since ?? incident.ended ?? now;
  const folds = scale.stretches.filter((stretch) => stretch.quiet);
  return (
    <Track kind="ai" name="AI">
      {assessments.map(({ at, threat, title }, index) => {
        const x = scale.x(at);
        const width = Math.max(3, scale.x(assessments[index + 1]?.at ?? Math.max(end, at)) - x);
        // Its words go after a fold that would cut through them.
        const fold = folds.find((stretch) => x > stretch.x - 80 && x < stretch.x + stretch.width);
        const past = fold ? fold.x + fold.width - x : 0;
        const skip = width - past > 84 ? past : 0;
        return (
          <span key={index} className={`answer is-${threat ?? "unknown"}${index === on ? " is-on" : ""}`} data-assessment={index} style={placed(x, width, { "--rank": threat ? RANKS[threat] : 0, "--skip": skip, "--order": Math.min(index, 12) })}>
            <em>
              {threat ? levelLabel(threat) : "No answer"}
              {title && width - skip > 240 && <span> {title}</span>}
            </em>
          </span>
        );
      })}
      {asking && (
        <span className="answer is-asking" style={placed(scale.x(asking.since), Math.max(3, scale.x(now) - scale.x(asking.since)))}>
          <em>Looking at {some(asking.pictures)}</em>
        </span>
      )}
    </Track>
  );
}

/** The owner's lane: each answer, or that there is none yet. */
function Answers({ incident, scale }: { incident: IncidentDetail; scale: Scale }) {
  const { responses, recent } = incident;
  const inside = responses.filter(({ at }) => at <= scale.to);
  const late = responses.findLast(({ at }) => at > scale.to);
  return (
    <Track kind="you" name="You">
      {inside.map(({ response, at }, index) => (
        <span key={index} className="verdict" style={placed(scale.x(at))}>
          <Icon name="tick" />
          {VERDICTS[response]} {clock(at)}
        </span>
      ))}
      {late && (
        <span className="verdict is-late">
          <Icon name="tick" />
          {VERDICTS[late.response]}, {roughly(late.at - (incident.ended ?? scale.to))} after it ended
        </span>
      )}
      {responses.length === 0 && <span className={recent ? "verdict-none" : "verdict-none is-need"}>{recent ? "A report you asked for" : "No answer yet"}</span>}
    </Track>
  );
}

/** Everything that stays where it is while the playhead moves. */
const Rows = memo(function Rows({ incident, scale, now, camera, picture, event, assessment, live }: RowsProps) {
  const end = incident.ended ?? now;
  const requests = incident.events.map((item, index) => ({ item, index })).filter(({ item }) => !item.camera);
  const going = live.split(" ");
  return (
    <>
      <Track kind="times" name="">
        {scale.stretches.map((stretch) =>
          stretch.quiet ? (
            <span key={`quiet-${stretch.from}`} className="lane-quiet" style={placed(stretch.x, stretch.width)}>
              {roughly(stretch.to - stretch.from)}
            </span>
          ) : null,
        )}
        {ticks(scale).map(({ at, x, label }) => (
          <span key={at} className="lane-tick" style={placed(x)}>
            {label}
          </span>
        ))}
      </Track>
      {requests.length > 0 && (
        <Track kind="requests" name="Requests">
          {requests.map(({ item, index }) => (
            <span key={index} className="request" data-event={index} style={placed(scale.x(item.at))}>
              <i />
              {item.what}
            </span>
          ))}
        </Track>
      )}
      {incident.cameras.map((name) => {
        const { lines, bars, shots } = lane(incident, name, scale, end);
        return (
          <Track key={name} kind="camera" name={cameraLabel(name)} camera={name} lines={lines} on={camera === name} live={going.includes(name)}>
            {bars.map((bar, order) => {
              const className = ["bar", bar.event.what.startsWith("Alert") && "is-alert", bar.going && "is-going", event === bar.index && "is-on"].filter(Boolean).join(" ");
              return <span key={bar.index} className={className} data-event={bar.index} style={placed(bar.x, bar.width, { "--row": bar.line, "--order": Math.min(order, 12) })} />;
            })}
            {bars.map((bar) => (
              <span key={bar.index} className={`bar-words${bar.thin ? " is-thin" : ""}${event === bar.index ? " is-on" : ""}`} style={placed(bar.x, bar.after, { "--row": bar.line })}>
                {bar.words && <em>{bar.event.what}</em>}
              </span>
            ))}
            {shots.map((shot) => (
              <span key={shot.picture.token} className={`shot${shot.mark ? " is-mark" : ""}${picture === shot.picture.token ? " is-on" : ""}`} data-picture={shot.picture.token} style={placed(shot.x, shot.width, { "--row": shot.line })}>
                {!shot.mark && <img src={pictureAddress(incident.id, shot.picture.token)} alt="" loading="lazy" draggable={false} />}
              </span>
            ))}
          </Track>
        );
      })}
      {(incident.assessments.length > 0 || incident.doing?.what === "looking") && <Assessments incident={incident} scale={scale} now={now} on={assessment} />}
      <Answers incident={incident} scale={scale} />
      <div className="lanes-over">
        {scale.stretches.map((stretch) => stretch.quiet && <i key={stretch.from} className="fold" style={placed(stretch.x, stretch.width)} />)}
        {incident.ended === null && (
          <i className="now-line" style={placed(scale.x(now))}>
            <b>Now</b>
          </i>
        )}
      </div>
    </>
  );
});

interface LanesProps {
  incident: IncidentDetail;
  watching: Watching;
  now: number;
  zoom: number;
  onZoom: (zoom: number) => void;
  fold: boolean;
  /** A moment pointed at elsewhere, such as a sentence's picture. */
  pointed: Pointed | null;
  onAssessment: (index: number) => void;
}

/** Time from left to right, with a lane for each camera, the AI and the owner. */
export default function Lanes({ incident, watching, now, zoom, onZoom, fold, pointed, onAssessment }: LanesProps) {
  const { look, picture, clip, go } = watching;
  const [box, width] = useWidth(1000);
  const narrow = useMedia(NARROW);
  const lanes = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  /** A press that may turn into a drag, and what was under it. */
  const press = useRef<{ x: number; target: Element; camera: string | null; moved: boolean } | null>(null);
  /** A finger or a wheel moves the lanes, not the page. */
  const hand = useRef(false);
  const [hover, setHover] = useState<Pointed | null>(null);
  const [scrolled, setScrolled] = useState(0);

  const names = narrow ? width / 2 : NAMES;
  const scale = useMemo(() => {
    const fit = Math.max(120, width - (narrow ? 40 : NAMES + AFTER));
    if (!narrow) return makeScale(incident, now, fit * zoom, fold);
    const { seconds } = makeScale(incident, now, fit, fold);
    return makeScale(incident, now, clamp(seconds * PHONE_PACE, fit * 1.6, WIDEST), fold);
  }, [incident, now, width, narrow, zoom, fold]);

  const end = incident.ended ?? now;
  const at = clamp(look.at, scale.from, scale.to);
  const x = scale.x(at);
  const camera = clip?.event.camera ?? picture?.camera ?? null;
  const live = incident.events
    .filter((event) => event.camera && at >= event.at && at <= untilOf(event, end))
    .map((event) => event.camera)
    .join(" ");

  // The lanes keep the playhead in sight, or under the middle of a phone.
  useLayoutEffect(() => {
    const view = lanes.current;
    if (!view?.scrollTo) return;
    const behavior = calm() || look.how !== "step" ? "instant" : "smooth";
    if (narrow) {
      if (look.how === "scroll") return;
      hand.current = false;
      view.scrollTo({ left: x, behavior });
    } else if (look.how !== "drag") {
      const place = names + x;
      if (place < view.scrollLeft + names + 40 || place > view.scrollLeft + view.clientWidth - 40) view.scrollTo({ left: place - view.clientWidth / 2, behavior });
    }
  }, [x, narrow, look.how, names]);
  // With many cameras the lanes scroll up and down too.
  useEffect(() => {
    const view = lanes.current;
    const row = view?.querySelector<HTMLElement>(".lane.is-shown");
    if (narrow || !view || !row) return;
    const top = row.offsetTop - 26;
    const bottom = row.offsetTop + row.offsetHeight;
    if (top < view.scrollTop) view.scrollTop = top;
    else if (bottom > view.scrollTop + view.clientHeight) view.scrollTop = bottom - view.clientHeight;
  }, [camera, narrow]);
  useEffect(() => lookAt(head.current), [x]);

  /** Where a pointer is on the lanes, in pixels from their first moment. */
  const place = (clientX: number) => clamp(clientX - (inner.current?.getBoundingClientRect().x ?? 0) - names, 0, scale.width);
  const choose = (target: Element, clientX: number) => {
    const data = target.closest<HTMLElement>("[data-picture], [data-assessment], [data-event]")?.dataset ?? {};
    const on = target.closest<HTMLElement>("[data-camera]")?.dataset.camera ?? null;
    if (data.picture !== undefined) watching.showPicture(data.picture);
    else if (data.assessment !== undefined) onAssessment(Number(data.assessment));
    else if (data.event !== undefined && !incident.events[Number(data.event)].camera) watching.showEvent(Number(data.event));
    else go(scale.at(place(clientX)), "step", { camera: on, event: data.event === undefined ? null : incident.events[Number(data.event)] });
  };
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Element;
    if (narrow || event.button !== 0 || target.closest(".lane-name")) return;
    press.current = { x: event.clientX, target, camera: target.closest<HTMLElement>("[data-camera]")?.dataset.camera ?? null, moved: false };
    lanes.current?.setPointerCapture?.(event.pointerId);
    setHover(null);
  };
  const onPointerMove = (event: PointerEvent) => {
    const pressed = press.current;
    if (pressed) {
      if (!pressed.moved && Math.abs(event.clientX - pressed.x) < 4) return;
      pressed.moved = true;
      const to = scale.at(place(event.clientX));
      // On a camera's lane, its own pictures, where it has something to show.
      const own = incident.events.some((item) => item.camera && item.camera === pressed.camera && to >= item.at && to <= untilOf(item, end));
      go(to, "drag", { camera: own ? pressed.camera : null });
      return;
    }
    if (narrow || event.pointerType !== "mouse") return;
    const target = event.target as Element;
    if (target.closest(".lane-name")) return setHover(null);
    const to = scale.at(place(event.clientX));
    setScrolled(lanes.current?.scrollLeft ?? 0);
    setHover({ at: to, picture: nearest(incident.pictures, to, target.closest<HTMLElement>("[data-camera]")?.dataset.camera ?? null) });
    lookAt({ x: event.clientX, y: event.clientY });
  };
  const onPointerUp = (event: PointerEvent) => {
    const pressed = press.current;
    press.current = null;
    if (pressed && !pressed.moved) choose(pressed.target, event.clientX);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    go(event.key === "Home" ? scale.from : end, "step");
  };

  // React's own wheel listener can't keep the page from zooming.
  useEffect(() => {
    const view = lanes.current;
    if (!view) return;
    const onWheel = (event: WheelEvent) => {
      hand.current = true;
      if (!event.ctrlKey || narrow) return;
      event.preventDefault();
      onZoom(clamp(zoom * (event.deltaY < 0 ? 1.25 : 0.8), 1, 16));
    };
    view.addEventListener("wheel", onWheel, { passive: false });
    return () => view.removeEventListener("wheel", onWheel);
  }, [narrow, zoom, onZoom]);

  const ghost = narrow ? null : (hover ?? pointed);
  const ghostX = ghost ? scale.x(ghost.at) : 0;
  const playhead = (
    <div ref={head} className={`playhead${look.how === "play" ? " is-playing" : ""}`} style={narrow ? undefined : { transform: `translateX(${(names + x).toFixed(1)}px)` }} aria-hidden="true">
      <Eye />
    </div>
  );
  return (
    <div ref={box} className="lanes-box">
      {ghost && (
        <div className="peek" style={{ left: clamp(names + ghostX - scrolled, 84, Math.max(84, width - 84)) }} aria-hidden="true">
          {ghost.picture && <img src={pictureAddress(incident.id, ghost.picture.token)} alt="" />}
          <b>{exactClock(ghost.at)}</b>
        </div>
      )}
      <div
        ref={lanes}
        className="lanes"
        role="slider"
        tabIndex={0}
        aria-label="Moment"
        aria-valuemin={0}
        aria-valuemax={Math.round(scale.to - scale.from)}
        aria-valuenow={Math.round(at - scale.from)}
        aria-valuetext={`${exactClock(at)}, ${lasting(at - scale.from)} in${camera ? `. ${cameraLabel(camera)}` : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (press.current = null)}
        onPointerLeave={() => setHover(null)}
        onClick={(event) => narrow && choose(event.target as Element, event.clientX)}
        onTouchStart={() => {
          hand.current = true;
          if (narrow && watching.playing) watching.video.current?.pause();
        }}
        onScroll={(event) => {
          if (narrow && hand.current && !watching.playing) go(scale.at(event.currentTarget.scrollLeft), "scroll");
        }}
        onKeyDown={onKeyDown}
      >
        <div ref={inner} className="lanes-inner" style={{ width: names + scale.width + (narrow ? width / 2 : AFTER), "--names": `${names}px`, "--track": `${scale.width}px` } as CSSProperties}>
          <Rows incident={incident} scale={scale} now={now} camera={camera} picture={clip ? null : (picture?.token ?? null)} event={watching.event} assessment={incident.assessments.findLastIndex((assessment) => assessment.at <= at)} live={live} />
          {ghost && <i className="ghost" style={{ transform: `translateX(${names + ghostX}px)` }} />}
          {!narrow && playhead}
        </div>
      </div>
      {narrow && playhead}
    </div>
  );
}
