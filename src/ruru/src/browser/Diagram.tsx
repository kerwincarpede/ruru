import "./diagram.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Diagram as Drawing, DiagramActor, DiagramStep, IncidentDetail } from "../app/api";
import { exactClock } from "../app/times";
import { announce } from "./announce";
import Cites, { type CitesProps } from "./Cites";
import { DISC, plan, stepAt, targetOf, type PlannedPlace, type Target } from "./diagram";
import { useWidth } from "./hooks";
import Icon from "./Icon";
import { pictureAddress } from "./incidentData";
import type { Watching } from "./watching";

export const STEP_MS = 2600;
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
  if (actor === null) return <rect className={className} x={x - 8.5} y={y - 8.5} width="17" height="17" rx="2" transform={`rotate(45 ${x} ${y})`} />;
  if (actor % 2 === 1) return <rect className={className} x={x - DISC + 1} y={y - DISC + 1} width={2 * DISC - 2} height={2 * DISC - 2} rx="5" />;
  return <circle className={className} cx={x} cy={y} r={DISC - 0.5} />;
}

function Number({ step, index }: { step: DiagramStep; index: number }) {
  return (
    <svg className={`step-number ${styleOf(step.actor)}`} viewBox="0 0 28 28" aria-hidden="true">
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
  current: number | null;
  walking: boolean;
  onStep: (step: number) => void;
}

function Map({ diagram, room, current, walking, onStep }: MapProps) {
  const { width, height, places, stops, legs, wall } = useMemo(() => plan(diagram, room), [diagram, room]);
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

function shows(target: Target, incident: IncidentDetail, { look, clip }: Watching): boolean {
  if (clip) return false;
  if ("picture" in target) return look.picture === target.picture;
  return look.picture === null && look.at === ("event" in target ? incident.events[target.event].at : target.at);
}

export default function Diagram({ diagram, ...props }: Omit<CitesProps, "cites"> & { diagram: Drawing }) {
  const { incident, watching } = props;
  const { steps, places, actors } = diagram;
  const [box, room] = useWidth(358);
  const [chosen, setChosen] = useState<number | null>(null);
  const [walk, setWalk] = useState(false);
  const { look, clip } = watching;
  const kept = chosen !== null && shows(targetOf(steps[chosen], incident), incident, watching);
  const current = kept ? chosen : stepAt(steps, look.at, clip ? null : look.picture);
  const walking = walk && kept;

  const show = (index: number) => {
    const target = targetOf(steps[index], incident);
    if ("picture" in target) watching.showPicture(target.picture);
    else if ("event" in target) watching.showEvent(target.event);
    else watching.go(target.at, "step");
    setChosen(index);
  };
  const begin = () => {
    show(0);
    setWalk(true);
    announce(`Step 1. ${steps[0].text}`);
  };
  const onward = useRef(() => {});
  useEffect(() => {
    onward.current = () => {
      const next = (chosen ?? 0) + 1;
      if (next >= steps.length) return setWalk(false);
      show(next);
      announce(`Step ${next + 1}. ${steps[next].text}`);
    };
  });
  useEffect(() => {
    if (!walking) return;
    const timer = window.setTimeout(() => onward.current(), STEP_MS);
    return () => window.clearTimeout(timer);
  }, [walking, chosen]);

  const now = current === null ? null : steps[current];
  const actor = now?.actor ?? null;
  return (
    <section className="diagram">
      <div className="diagram-head">
        <h2>How it happened</h2>
        {steps.length > 1 && (
          <button type="button" className="browser-button" onClick={() => (walking ? setWalk(false) : begin())}>
            <Icon name={walking ? "stop" : "play"} />
            {walking ? "Stop" : "Walk through it"}
          </button>
        )}
      </div>
      <div className="diagram-body">
        <div className="diagram-map" ref={box}>
          <div className={`diagram-who${walking ? " is-walking" : ""}`}>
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
          <Map diagram={diagram} room={room} current={current} walking={walking} onStep={show} />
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
