import "./diagram.css";
import { useEffect, useMemo, useRef } from "react";
import type { Diagram as Drawing, DiagramActor, DiagramStep, IncidentDetail } from "../app/api";
import { exactClock } from "../app/times";
import Cites, { type CitesProps } from "./Cites";
import { DISC, plan, type PlannedPlace } from "./details/diagram";
import { useWidth } from "./hooks";
import Icon from "./Icon";
import { pictureAddress } from "./incidentData";
import { reveal } from "./reveal";
import type { Walk } from "./walk";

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
      <rect className="map-roof" x={x + roof} y={y + roof} width={width - 2 * roof} height={height - 2 * roof} rx="1" />
      <path className="map-roof" d={corners.map(([left, top, right, down]) => `M${left + right} ${top + down}l${right * (roof - 1)} ${down * (roof - 1)}`).join("")} />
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
        <path className="map-rail" d={`M${x} ${y + 8}h${width}M${x} ${y + height - 8}h${width}`} />
        <rect className="map-post" x={x - 2} y={y} width="7" height={height} rx="2" />
        <rect className="map-post" x={x + width - 5} y={y} width="7" height={height} rx="2" />
      </>
    );
  }
  if (kind === "outside") {
    return (
      <>
        <rect x={x} y={y} width={width} height={height} />
        <path className="map-kerb" d={`M${x} ${y + 1}h${width}M${x} ${y + height - 1}h${width}`} />
      </>
    );
  }
  return <rect x={x} y={y} width={width} height={height} rx="16" />;
}

function Mark({ x, y, actor, seen }: { x: number; y: number; actor: number | null; seen: boolean }) {
  const className = `stop-mark${seen ? "" : " is-unseen"}`;
  if (actor === null) return <rect className={className} x={x - 10.5} y={y - 10.5} width="21" height="21" rx="4.5" transform={`rotate(45 ${x} ${y})`} />;
  if (actor % 2 === 1) return <rect className={className} x={x - DISC + 1} y={y - DISC + 1} width={2 * DISC - 2} height={2 * DISC - 2} rx="5" />;
  return <circle className={className} cx={x} cy={y} r={DISC - 0.5} />;
}

function Number({ step, index }: { step: DiagramStep; index: number }) {
  return (
    <svg className={`step-number ${styleOf(step.actor)}`} viewBox="-1 -1 30 30" aria-hidden="true">
      <Mark x={14} y={14} actor={step.actor} seen={step.seen} />
      <text x="14" y="18.5" textAnchor="middle">
        {index + 1}
      </text>
    </svg>
  );
}

interface MapProps {
  diagram: Drawing;
  room: number;
  scale: number;
  current: number | null;
  walking: boolean;
  onStep: (step: number) => void;
}

function Map({ diagram, room, scale, current, walking, onStep }: MapProps) {
  const { width, height, places, stops, legs, wall } = useMemo(() => plan(diagram, room / scale), [diagram, room, scale]);
  const later = (step: number) => (walking && current !== null && step > current ? " is-later" : "");
  const arriving = legs.find(({ to }) => to === current);
  return (
    <svg className={`map${walking ? " is-walking" : ""}`} viewBox={`0 0 ${width} ${height}`} width={room} height={(height * room) / width} aria-hidden="true">
      {wall && <rect className="map-wall" {...wall} rx="8" />}
      {places.map((place, index) => (
        <g key={index} className={`place is-${place.kind}${current !== null && diagram.steps[current].place === index ? " is-here" : ""}`}>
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
        <g key={`${from}-${to}`} className={`leg ${styleOf(actor)}${seen ? "" : " is-unseen"}${later(to)}`}>
          <path className="leg-line" d={path} />
          <path className="leg-tip" d={tip} />
        </g>
      ))}
      {arriving && (
        <g key={`here-${arriving.to}`} className={`leg is-here${arriving.seen ? "" : " is-unseen"}`}>
          <path className="leg-line" d={arriving.path} pathLength={arriving.seen ? 1 : undefined} />
          <path className="leg-tip" d={arriving.tip} />
        </g>
      )}
      {stops.map(({ step, x, y, actor, seen }) => (
        <g key={step} className={`stop ${styleOf(actor)}${step === current ? " is-here" : ""}${later(step)}`} data-step={step} onClick={() => onStep(step)}>
          <circle className="stop-reach" cx={x} cy={y} r="18" />
          {step === current && <circle className="stop-ring" cx={x} cy={y} r={DISC + 3} />}
          <Mark x={x} y={y} actor={actor} seen={seen} />
          <text x={x} y={y + 4.5} textAnchor="middle">
            {step + 1}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Portrait({ incident, actor, index }: { incident: IncidentDetail; actor: DiagramActor; index: number }) {
  return <span className={`portrait ${styleOf(index)}`}>{actor.picture && <img src={pictureAddress(incident.id, actor.picture)} alt="" loading="lazy" />}</span>;
}

export default function Diagram({ diagram, walk, ...props }: Omit<CitesProps, "cites"> & { diagram: Drawing; walk: Walk }) {
  const { incident } = props;
  const { steps, places, actors } = diagram;
  const { current, walking, going, show, move, toggle, stop } = walk;
  const [box, room] = useWidth(358);
  const [rem, letter] = useWidth(16);
  const whole = useRef<HTMLElement>(null);
  const who = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const toggler = useRef<HTMLButtonElement>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!walking) {
      started.current = false;
      return;
    }
    const part = (selector: string) => whole.current?.querySelector(selector);
    const place = part(".place.is-here");
    if (started.current || !reveal([part(".diagram-head"), place], [part(".diagram-map")])) reveal([part(".stop.is-here")], [place, part(".steps .is-current")], (head.current?.offsetHeight ?? 0) + (who.current?.offsetHeight ?? 0));
    started.current = true;
  }, [walking, current]);

  const now = current === null ? null : steps[current];
  const actor = now?.actor ?? null;
  return (
    <section className="diagram" ref={whole}>
      <div ref={head} className={`diagram-head${walking ? " is-walking" : ""}`}>
        <h2>
          {walking && current !== null ? (
            <>
              <span className="visually-hidden">How it happened:</span> Step {current + 1} of {steps.length}
            </>
          ) : (
            "How it happened"
          )}
        </h2>
        {steps.length > 1 && (
          <div className="diagram-keys">
            {walking && (
              <button key="before" type="button" className="browser-button is-square" aria-label="Step before" aria-disabled={current === 0} onClick={() => move(-1)}>
                <Icon name="previous" />
              </button>
            )}
            <button key="walk" ref={toggler} type="button" className={`browser-button diagram-walk${walking ? " is-square" : ""}`} aria-label={walking ? (going ? "Pause" : "Go on") : undefined} onClick={toggle}>
              <Icon name={going ? "pause" : "play"} />
              {!walking && "Walk through it"}
            </button>
            {walking && (
              <>
                <button type="button" className="browser-button is-square" aria-label="Step after" aria-disabled={current === steps.length - 1} onClick={() => move(1)}>
                  <Icon name="next" />
                </button>
                <button
                  type="button"
                  className="browser-button is-square"
                  aria-label="Stop"
                  onClick={() => {
                    toggler.current?.focus({ preventScroll: true });
                    stop();
                  }}
                >
                  <Icon name="close" />
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="diagram-body">
        <div className="diagram-map" ref={box}>
          <div ref={rem} className="diagram-rem" />
          <div ref={who} className={`diagram-who${walking ? " is-walking" : ""}`}>
            <ul aria-label="Who">
              {actors.map((item, index) => (
                <li key={index} className={styleOf(index)}>
                  <Portrait incident={incident} actor={item} index={index} />
                  <span>{item.name}</span>
                </li>
              ))}
            </ul>
            {walking && now && (
              <p key={current} className="diagram-now" aria-hidden="true">
                {actor !== null && actors[actor] && <Portrait incident={incident} actor={actors[actor]} index={actor} />}
                <span>
                  <b>{now.text}</b>
                  <small>
                    {exactClock(now.at)}, {places[now.place]?.name}
                  </small>
                </span>
              </p>
            )}
          </div>
          <Map diagram={diagram} room={room} scale={letter / 16} current={current} walking={walking} onStep={show} />
          {steps.some(({ seen }) => !seen) && (
            <p className="diagram-key">
              <svg viewBox="0 0 34 8" aria-hidden="true">
                <path d="M1 4h32" />
              </svg>
              Worked out, not on camera
            </p>
          )}
        </div>
        <ol className="steps" aria-label="Step by step">
          {steps.map((step, index) => (
            <li key={index} className={index === current ? "is-current" : undefined}>
              <button type="button" className="step" aria-current={index === current ? "step" : undefined} onClick={() => show(index)}>
                <Number step={step} index={index} />
                <span>
                  {step.text}
                  <small>
                    {!step.seen && <em>Not on camera</em>}
                    <span>{exactClock(step.at)}</span>, {places[step.place]?.name}
                    {actors.length > 1 && step.actor !== null && <span className="visually-hidden">, {actors[step.actor]?.name}</span>}
                  </small>
                </span>
              </button>
              <Cites {...props} cites={step.cites} />
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
