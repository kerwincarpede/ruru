import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import { clock } from "../../app/times";
import Owl, { type OwlMood } from "../../app/Owl";
import CauseLines from "../../ui/CauseLines";
import Icon, { type IconName } from "../../ui/Icon";
import Name from "../../ui/Name";
import { rang } from "../cause";
import { levelLabel, VERDICTS } from "../incidentData";
import { arrangeDay, type Column, type DayPlan, type PlacedNode, type Scrolled } from "./arrangeDay";
import Bar from "./Bar";
import { currentAt, tellDay, type DayNode, type DayStory } from "./day";
import Drawing, { Scroller } from "./Drawing";
import { Mark, Reading, Waits } from "./parts";
import { usePlaying, useWheel, type Player } from "./player";
import { readDay } from "./reading";
import { useLeft, type Left } from "./left";
import { boxed } from "./room";
import { sceneOfDay } from "./scene";
import { pictureKey } from "../incidents/pictures";
import Still from "../incidents/Still";
import { carried, type TimeMap } from "./time";
import { useRoom } from "./useRoom";

const JUST = 0.001;
const FRESH = 2;
const BEFORE = 0.6;
const APART = 50;
const TRACK = 0.6;
const LEAD = 0.2;
const NARROW = 500;
const SMALL = 80;

interface DayDiagramProps {
  inside: IncidentItem[];
  detailOf: (id: string) => IncidentDetail | null;
  now: number;
  player: Player;
  first: string | null;
  from: Left | null;
  path: string;
  still: boolean;
  onIncident: (id: string) => void;
  onCurrent: (id: string) => void;
}

const THREAT_ICONS: Record<string, IconName> = { high: "danger", medium: "warning", low: "shield", none: "shield-check", null: "help" };

function wordsOf({ kind, name, threat, verdict }: DayNode): { name: string; icon: IconName; look: string } {
  if (kind === "threat") return { name: threat ? levelLabel(threat) : "Not assessed", icon: THREAT_ICONS[String(threat)], look: `is-${threat ?? "unknown"}` };
  if (kind === "answer") return { name: verdict ? VERDICTS[verdict] : "No answer", icon: verdict === "confirmed" ? "flag" : verdict ? "check" : "help", look: `is-${verdict ?? "open"}` };
  return { name, icon: kind === "alarm" ? "siren" : kind === "camera" ? "camera" : "search", look: kind === "alarm" ? "is-alarm" : "" };
}

interface NodeProps {
  placed: PlacedNode;
  player: Player;
  current: number | null;
  chosen: boolean;
  onChoose: (node: DayNode) => void;
}

const Node = memo(function Node({ placed: { node, box, picture }, player, current, chosen, onChoose }: NodeProps) {
  const { lit, faces } = node;
  const count = usePlaying(player, ({ play }) => lit.reduce((all, { at }) => all + Number(at <= play + JUST), 0));
  const now = usePlaying(player, ({ play }) => lit.some(({ incident, at }) => incident === current && at <= play + JUST && play - at < FRESH * 2));
  const face = usePlaying(player, ({ play }) => faces.findLast(({ at }) => at <= play + JUST)?.picture ?? null);
  const { name, icon, look } = wordsOf(node);
  const state = [picture && "has-picture", count > 0 && "is-on", now && "is-now", chosen && "is-chosen"].filter(Boolean).join(" ");
  return (
    <button type="button" className={`activity-node ${look} ${state}`} style={boxed(box)} aria-pressed={chosen} aria-label={`${name}: ${lit.length}`} onClick={() => onChoose(node)}>
      {picture && <span className="activity-node-picture">{face ? <Still picture={face} /> : <Icon name="camera" />}</span>}
      <span className="activity-node-name">
        <Icon name={icon} />
        <b>
          <Name>{name}</Name>
        </b>
        <em className="number">{count}</em>
      </span>
    </button>
  );
});

function Card({ item, plan, onOpen }: { item: IncidentItem | null; plan: DayPlan; onOpen: () => void }) {
  const { look, ...box } = plan.card;
  return (
    <button type="button" className={`activity-card is-${look}${look === "row" && box.h < SMALL ? " is-low" : ""}`} style={boxed(box)} disabled={!item} onClick={onOpen}>
      {item ? (
        <>
          <span className="activity-card-picture">
            <Still picture={item.picture && pictureKey(item.id, item.picture)} large={look === "picture"} />
          </span>
          <span className="activity-card-text">
            <b>{item.title}</b>
            {(look !== "row" || box.w > NARROW) && look !== "picture" && <CauseLines item={item} alarmsOnly oneLine={look !== "tall"} />}
            <span className="number">{clock(item.started)}</span>
          </span>
          <Icon name="chevron-right" />
        </>
      ) : (
        <span className="activity-card-text">Nothing yet</span>
      )}
    </button>
  );
}

function DayOwl({ story, plan, player }: { story: DayStory; plan: DayPlan; player: Player }) {
  const mood = usePlaying(player, ({ play }): OwlMood => {
    if (story.incidents.every(({ looked }) => looked === null) && !story.links.some(({ from }) => from === "ai")) return "asleep";
    if (story.incidents.some(({ looked, judged }) => looked !== null && play > looked - 0.5 && play < judged + 0.3)) return "searching";
    return play >= story.incidents[0].opened ? "awake" : "scanning";
  });
  return (
    <div className="activity-ai" style={boxed(plan.ai)}>
      <Owl mood={mood} />
    </div>
  );
}

const latestIn = (nodes: DayNode[], abreast: number) => (play: number) => {
  let latest = -1;
  let row = -1;
  nodes.forEach(({ lit }, index) => {
    for (const { at } of lit)
      if (at <= play + LEAD && at > latest) {
        latest = at;
        row = index;
      }
  });
  return row < 0 ? [] : [Math.floor(row / abreast)];
};

export default function DayDiagram({ inside, detailOf, now, player, first, from, path, still, onIncident, onCurrent }: DayDiagramProps) {
  const [box, room] = useRoom();
  const [scrolled, setScrolled] = useState<Scrolled>({ sources: 0, cameras: 0 });
  const [picked, setPicked] = useState<string | null>(null);
  const story = useMemo(() => tellDay(inside, detailOf, now), [inside, detailOf, now]) as DayStory;
  const plan = useMemo(() => arrangeDay(story, room), [story, room]);
  const scene = useMemo(() => sceneOfDay(story, plan, scrolled), [story, plan, scrolled]);
  const lines = useMemo(() => readDay(story), [story]);
  const loaded = useRef<TimeMap | null>(null);
  const settled = useRef(false);
  const known = inside.some(({ id }) => detailOf(id) !== null);
  const { map, stops, incidents } = story;

  useLayoutEffect(() => {
    const tape = { total: map.total, stops: stops.map(({ play }) => play), live: false };
    const { play, playing, total } = player.now();
    const one = incidents.find(({ item }) => item.id === first);
    if (from && (!loaded.current || !settled.current)) player.load(tape, Math.min(map.total, map.toPlay(from.at) + from.inside), false);
    else if (loaded.current) player.load(tape, still && play >= total ? map.total : carried(loaded.current, map, play, false), playing);
    else if (still) player.load(tape, one?.settled ?? map.total);
    else player.load(tape, one && one !== incidents[0] ? one.opened - BEFORE : 0);
    loaded.current = map;
    settled.current = known;
  }, [player, map, stops, incidents, first, from, path, still, known]);

  const onMove = useCallback(() => setPicked(null), []);
  useWheel(player, box, onMove);
  useLeft(player, path, map);
  const entered = incidents.findIndex(({ item }) => item.id === first);
  const at = usePlaying(player, ({ play }) => {
    const until = incidents[entered]?.opened ?? 0;
    return play < until && play >= until - BEFORE - JUST ? entered : currentAt(story, play);
  });
  const current = at === null ? null : incidents[at].item;
  const id = current?.id ?? null;
  useLayoutEffect(() => {
    if (id) onCurrent(id);
  }, [id, onCurrent]);

  const node = [...plan.nodes, ...plan.sources.nodes, ...plan.cameras.nodes].find((one) => one.node.key === picked)?.node;
  const chosen = useMemo(() => (node ? new Set(node.lit.map(({ incident }) => incident)) : null), [node]);
  const here = useRef({ at, picked });
  useLayoutEffect(() => {
    here.current = { at, picked };
  });
  const choose = useCallback(
    (next: DayNode) => {
      const all = next.lit.map(({ incident }) => incident);
      const place = here.current.at === null ? -1 : all.indexOf(here.current.at);
      const incident = all[here.current.picked === next.key ? (place + 1) % all.length : Math.max(0, place)];
      setPicked(next.key);
      player.seek((next.kind === "answer" ? incidents[incident].answered : incidents[incident].settled) + 0.005);
    },
    [player, incidents],
  );
  const abreast = plan.cameras.abreast;
  const latest = useMemo(() => ({ sources: latestIn(story.sources, 1), cameras: latestIn(story.cameras, abreast) }), [story, abreast]);
  const nodes = (placed: PlacedNode[]) =>
    placed.map((one) => <Node key={one.node.key} placed={one} player={player} current={at} chosen={one.node.key === picked} onChoose={choose} />);
  const told = useMemo(() => {
    const wide = room.width * TRACK;
    const said = new Set<string>();
    let last = -APART;
    for (const { item, opened } of incidents) {
      const x = (opened / map.total) * wide;
      if (x - last <= APART) continue;
      last = x;
      said.add(item.id);
    }
    return said;
  }, [incidents, map, room.width]);
  const marks = (
    <>
      <Waits map={map} room={room} />
      {incidents.map(({ item, opened }) => (
        <Mark key={item.id} map={map} kind={rang(item) ? "alarm" : "moment"} at={opened}>
          {told.has(item.id) && <small className="number">{clock(item.started)}</small>}
        </Mark>
      ))}
    </>
  );
  const column = (which: keyof Scrolled, label: string, { view, rows, nodes: placed }: Column) =>
    placed.length > 0 && (
      <Scroller player={player} view={view} rows={rows} rowAt={latest[which]} still={still} label={label} onScrolled={(top) => setScrolled((before) => ({ ...before, [which]: top }))}>
        {nodes(placed)}
      </Scroller>
    );
  return (
    <>
      <div ref={box} className={plan.frame ? "activity-main is-day is-gathered" : "activity-main is-day"}>
        <Reading label="The day" lines={lines} />
        <Drawing player={player} scene={scene} still={still} chosen={chosen}>
          {plan.heads.map(({ x, text }) => (
            <span key={text} className="activity-column" style={{ left: x }}>
              {text}
            </span>
          ))}
          <DayOwl story={story} plan={plan} player={player} />
          <Card item={current} plan={plan} onOpen={() => id && onIncident(id)} />
          {nodes(plan.nodes)}
          {plan.frame && <i className="activity-group" style={boxed(plan.frame)} />}
          {column("sources", "Started by", plan.sources)}
          {column("cameras", "Cameras", plan.cameras)}
        </Drawing>
      </div>
      <Bar player={player} still={still} map={map} timeAt={(play) => ({ at: map.toTime(play), now: false })} marks={marks} onMove={onMove} />
    </>
  );
}
