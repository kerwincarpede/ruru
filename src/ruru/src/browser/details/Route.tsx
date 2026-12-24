import "./route.css";
import { useContext, useEffect, useMemo, useRef } from "react";
import type { Diagram, DiagramStep, IncidentDetail } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import Button, { IconButton } from "../../ui/Button";
import { Names } from "../../ui/names";
import Picture from "../../ui/Picture";
import { useWidth } from "../hooks";
import { pictureAddress } from "../incidentData";
import { calm } from "../gaze";
import { DISC, pictureOf, plan, type PlannedPlace } from "./diagram";
import type { Walk } from "./useWalk";

const STYLES = 4;

const styleOf = (actor: number | null) => (actor === null ? "is-place" : `is-actor-${actor % STYLES}`);

function Building({ x, y, width, height }: PlannedPlace) {
  const roof = 4;
  const corners = [
    [x, y, 1, 1],
    [x + width, y, -1, 1],
    [x + width, y + height, -1, -1],
    [x, y + height, 1, -1],
  ];
  return (
    <>
      <rect x={x} y={y} width={width} height={height} rx="3" />
      <rect className="route-roof" x={x + roof} y={y + roof} width={width - 2 * roof} height={height - 2 * roof} rx="1" />
      <path className="route-roof" d={corners.map(([left, top, right, down]) => `M${left + right} ${top + down}l${right * (roof - 1)} ${down * (roof - 1)}`).join("")} />
    </>
  );
}

function Shape({ place }: { place: PlannedPlace }) {
  const { x, y, width, height, kind } = place;
  if (kind === "building") return <Building {...place} />;
  if (kind === "gate") {
    return (
      <>
        <rect x={x} y={y + 4} width={width} height={height - 8} rx="2" />
        <path className="route-rail" d={`M${x} ${y + 8}h${width}M${x} ${y + height - 8}h${width}`} />
        <rect className="route-post" x={x - 2} y={y} width="7" height={height} rx="2" />
        <rect className="route-post" x={x + width - 5} y={y} width="7" height={height} rx="2" />
      </>
    );
  }
  if (kind === "outside") {
    return (
      <>
        <rect x={x} y={y} width={width} height={height} />
        <path className="route-rail" d={`M${x} ${y + 1}h${width}M${x} ${y + height - 1}h${width}`} />
      </>
    );
  }
  return <rect x={x} y={y} width={width} height={height} rx="16" />;
}

function Mark({ x, y, actor, seen }: { x: number; y: number; actor: number | null; seen: boolean }) {
  const className = `route-mark${seen ? "" : " is-unseen"}`;
  if (actor === null) return <rect className={className} x={x - 10.5} y={y - 10.5} width="21" height="21" rx="4.5" transform={`rotate(45 ${x} ${y})`} />;
  if (actor % 2 === 1) return <rect className={className} x={x - DISC + 1} y={y - DISC + 1} width={2 * DISC - 2} height={2 * DISC - 2} rx="5" />;
  return <circle className={className} cx={x} cy={y} r={DISC - 0.5} />;
}

export function StepMark({ step, index, here }: { step: DiagramStep; index: number; here: boolean }) {
  return (
    <svg className={`route-number ${styleOf(step.actor)}${here ? " is-here" : ""}`} viewBox="-1 -1 30 30" aria-hidden="true">
      <Mark x={14} y={14} actor={step.actor} seen={step.seen} />
      <text x="14" y="18.5" textAnchor="middle">
        {index + 1}
      </text>
    </svg>
  );
}

interface MapProps {
  diagram: Diagram;
  room: number;
  scale: number;
  walk: Walk;
}

function Map({ diagram, room, scale, walk }: MapProps) {
  const { current, walking, show } = walk;
  const cameras = useContext(Names);
  const { width, height, places, stops, legs, wall } = useMemo(() => plan(diagram, room / scale, cameras), [diagram, room, scale, cameras]);
  const later = (step: number) => (walking && current !== null && step > current ? " is-later" : "");
  const arriving = walking ? legs.find(({ to }) => to === current) : undefined;
  return (
    <svg className="route-map" viewBox={`0 0 ${width} ${height}`} width={room} height={(height * room) / width} aria-hidden="true">
      {wall && <rect className="route-wall" {...wall} rx="8" />}
      {places.map((place, index) => (
        <g key={index} className={`route-place is-${place.kind}`}>
          <title>{place.name}</title>
          <Shape place={place} />
          <text>
            {place.lines.map((line, row) => (
              <tspan key={row} x={place.words.x} y={place.words.y + 13.5 + row * 18}>
                {line}
              </tspan>
            ))}
          </text>
        </g>
      ))}
      {legs.map(({ from, to, actor, seen, path, tip }) => (
        <g key={`${from}-${to}`} className={`route-leg ${styleOf(actor)}${seen ? "" : " is-unseen"}${later(to)}`}>
          <path className="route-line" d={path} />
          <path className="route-tip" d={tip} />
        </g>
      ))}
      {arriving && (
        <g key={`here-${arriving.to}`} className={`route-leg is-here${arriving.seen ? "" : " is-unseen"}`}>
          <path className="route-line" d={arriving.path} pathLength={arriving.seen ? 1 : undefined} />
          <path className="route-tip" d={arriving.tip} />
        </g>
      )}
      {stops.map(({ step, x, y, actor, seen }) => (
        <g key={step} className={`route-stop ${styleOf(actor)}${step === current ? " is-here" : ""}${later(step)}`} data-step={step} onClick={() => show(step)}>
          <circle className="route-reach" cx={x} cy={y} r="18" />
          {step === current && <circle className="route-ring" cx={x} cy={y} r={DISC + 3} />}
          <Mark x={x} y={y} actor={actor} seen={seen} />
          <text x={x} y={y + 4.5} textAnchor="middle">
            {step + 1}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Portrait({ id, picture, index }: { id: string; picture: string | null; index: number }) {
  return <span className={`route-portrait ${styleOf(index)}`}>{picture && <img src={pictureAddress(id, picture)} alt="" loading="lazy" />}</span>;
}

interface RouteProps {
  detail: IncidentDetail;
  diagram: Diagram;
  walk: Walk;
  onPicture: (token: string) => void;
}

function Shown({ detail, diagram, walk, onPicture }: RouteProps) {
  const { current } = walk;
  if (current === null) return null;
  const step = diagram.steps[current];
  const picture = step.seen ? pictureOf(step, detail) : undefined;
  const actor = step.actor === null ? undefined : diagram.actors[step.actor];
  return (
    <div className="route-shown">
      {picture ? (
        <button type="button" aria-label={`Larger picture, ${cameraLabel(picture.camera)}, ${exactClock(picture.at)}`} onClick={() => onPicture(picture.token)}>
          <Picture src={pictureAddress(detail.id, picture.token)} eager />
        </button>
      ) : (
        <Picture src={null}>
          <span className="route-none">{step.seen ? "No picture of this step" : "Not on camera"}</span>
        </Picture>
      )}
      <p>
        <b>{step.text}</b>
        <span className="number">
          {exactClock(step.at)}, {diagram.places[step.place]?.name}
          {actor && diagram.actors.length > 1 && `, ${actor.name}`}
        </span>
      </p>
    </div>
  );
}

export default function Route({ detail, diagram, walk, onPicture }: RouteProps) {
  const { steps, actors } = diagram;
  const { current, chosen, walking, going, move, toggle, stop } = walk;
  const [box, room] = useWidth(358);
  const [rem, letter] = useWidth(16);
  const whole = useRef<HTMLDivElement>(null);
  const toggler = useRef<HTMLSpanElement>(null);
  const begun = useRef(false);
  useEffect(() => {
    if (!walking) {
      begun.current = false;
      return;
    }
    const target = begun.current ? whole.current?.querySelector(".route-stop.is-here") : whole.current?.closest("section");
    target?.scrollIntoView?.({ block: begun.current ? "nearest" : "start", behavior: calm() ? "instant" : "smooth" });
    begun.current = true;
  }, [walking, current]);
  const focusToggle = () => toggler.current?.querySelector("button")?.focus({ preventScroll: true });
  return (
    <div ref={whole} className="route" role="group" aria-label="Map">
      {steps.length > 1 && (
        <div className="route-keys">
          {walking && <IconButton icon="chevron-left" label="Step before" aria-disabled={current === 0} onClick={() => move(-1)} />}
          <span ref={toggler}>
            {walking ? (
              <IconButton icon={going ? "pause" : "play"} label={going ? "Pause" : "Go on"} onClick={toggle} />
            ) : (
              <Button
                icon="play"
                onClick={() => {
                  toggle();
                  requestAnimationFrame(focusToggle);
                }}
              >
                Walk through it
              </Button>
            )}
          </span>
          {walking && (
            <>
              <IconButton icon="chevron-right" label="Step after" aria-disabled={current === steps.length - 1} onClick={() => move(1)} />
              <span className="route-count number">
                Step {(current ?? 0) + 1} of {steps.length}
              </span>
              <IconButton
                icon="close"
                label="Stop"
                kind="flat"
                onClick={() => {
                  stop();
                  requestAnimationFrame(focusToggle);
                }}
              />
            </>
          )}
        </div>
      )}
      <div className={`route-body${walking || chosen !== null ? " is-shown" : ""}`}>
        <div className="route-drawing" ref={box}>
          <div ref={rem} className="route-rem" />
          {(actors.length > 1 || actors[0]?.picture) && (
            <ul className="route-who" aria-label="Who">
              {actors.map(({ name, picture }, index) => (
                <li key={index}>
                  <Portrait id={detail.id} picture={picture} index={index} />
                  {name}
                </li>
              ))}
            </ul>
          )}
          <Map diagram={diagram} room={room} scale={letter / 16} walk={walk} />
          {steps.some(({ seen }) => !seen) && (
            <p className="route-key">
              <svg viewBox="0 0 34 8" aria-hidden="true">
                <path d="M1 4h32" />
              </svg>
              Worked out, not on camera
            </p>
          )}
        </div>
        {(walking || chosen !== null) && <Shown detail={detail} diagram={diagram} walk={walk} onPicture={onPicture} />}
      </div>
    </div>
  );
}
