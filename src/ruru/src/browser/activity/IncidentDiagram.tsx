import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import Owl, { type OwlMood } from "../../app/Owl";
import AnswerButtons from "../../ui/AnswerButtons";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { PictureLabel } from "../../ui/Picture";
import ThreatChip from "../../ui/ThreatChip";
import { UNDO_MS, useAnswers } from "../answers";
import { activityAddress, incidentAddress } from "../address";
import { VERDICTS } from "../incidentData";
import { usePlaceActions } from "../incidents/usePlace";
import { useReply } from "../useReply";
import { arrangeIncident, type PlacedSource, type Plan } from "./arrange";
import Bar from "./Bar";
import Drawing, { Scroller } from "./Drawing";
import type { Lane, Reach } from "./lanes";
import { useLeft, type Left } from "./left";
import { tellIncident, type IncidentStory } from "./model";
import { Lit, Mark, Reading, Waits } from "./parts";
import { usePlaying, useWheel, type Player } from "./player";
import { readIncident, shortDate } from "./reading";
import { around, boxed } from "./room";
import { EDGE, sceneOfIncident } from "./scene";
import { pictureKey } from "../incidents/pictures";
import Still from "../incidents/Still";
import { carried, type TimeMap } from "./time";
import { useRoom } from "./useRoom";

const JUST = 0.001;
const NEARLY = 0.9;
const RUN_UP = 1.1;
const APART = 0.08;
const LEAD = 0.6;

export type Pinned = Pick<Left, "at" | "camera">;

interface IncidentDiagramProps {
  item: IncidentItem;
  detail: IncidentDetail | null;
  now: number;
  player: Player;
  from: Left | null;
  still: boolean;
}

interface Seeker {
  player: Player;
  go: (play: number, pin?: Pinned | null) => void;
}

const onlyAfter = (time: number) => time + 0.005;

const insetBy = ({ top, right, bottom, left }: Reach) => [top, right, bottom, left].map((by) => `${-by.toFixed(1)}px`).join(" ");

const momentAt = ({ moments }: IncidentStory, play: number) => moments.findLastIndex((moment) => moment.play <= play + JUST);

function shotOf({ moments }: IncidentStory, index: number, pinned: Pinned | null) {
  const moment = moments[index];
  if (!moment) return null;
  return (pinned?.at === moment.at ? moment.shots.find(({ camera }) => camera === pinned.camera) : undefined) ?? moment.best;
}

function useShown(player: Player, story: IncidentStory, pinned: Pinned | null) {
  return shotOf(story, usePlaying(player, ({ play }) => momentAt(story, play)), pinned);
}

interface MonitorProps {
  item: IncidentItem;
  story: IncidentStory;
  player: Player;
  pinned: Pinned | null;
  plan: Plan;
  onLeave: () => void;
}

function Monitor({ item, story, player, pinned, plan, onLeave }: MonitorProps) {
  const { show } = usePlaceActions();
  const shot = useShown(player, story, pinned);
  const camera = shot && cameraLabel(shot.camera);
  return (
    <button
      type="button"
      className={plan.monitor.x === 0 ? "activity-monitor is-bleeding" : "activity-monitor"}
      style={boxed(plan.monitor)}
      aria-label={shot ? `Open the incident at ${camera}, ${exactClock(shot.at)}` : "Open the incident"}
      onClick={() => {
        onLeave();
        show(item.id, shot ? { at: shot.at, camera: shot.camera } : {});
      }}
    >
      {shot ? (
        <>
          <Still picture={shot.token && pictureKey(item.id, shot.token)} large />
          <PictureLabel>
            <Icon name="camera" />
            <Name oneLine>{camera as string}</Name>
          </PictureLabel>
          <PictureLabel side="right">
            <span className="number">{exactClock(shot.at)}</span>
          </PictureLabel>
        </>
      ) : (
        <span className="activity-none">
          <Icon name="no-picture" />
          {story.moments.length > 0 ? "No picture yet" : story.known ? "No picture saved" : ""}
        </span>
      )}
    </button>
  );
}

function SourceCard({ placed: { source, box, look, short, lines }, player, go }: Seeker & { placed: PlacedSource }) {
  const { kind, name, about, at, lit } = source;
  return (
    <Lit player={player} lit={[lit]}>
      {(state) => (
        <button type="button" className={`activity-source is-${look}${kind === "alarm" ? " is-alarm" : ""}${state}`} style={{ ...boxed(box), "--source-lines": lines } as CSSProperties} onClick={() => go(onlyAfter(lit))}>
          <span className="activity-source-icon">
            <Icon name={kind === "alarm" ? "siren" : kind === "camera" ? "camera" : "search"} />
          </span>
          <span className="activity-source-text">
            <b>
              <Name>{name}</Name>
            </b>
            <span className="number">{short && kind === "alarm" && at !== null ? exactClock(at) : about}</span>
          </span>
        </button>
      )}
    </Lit>
  );
}

interface LaneProps extends Seeker {
  lane: Lane;
  item: IncidentItem;
  current: { at: number; camera: string } | null;
}

function LaneRow({ lane, item, current, player, go }: LaneProps) {
  const { track, band, label, look, told, camera, shots } = lane;
  const { name, about, lit, seen, open } = track;
  const busy = useMemo(() => seen.map(({ from, to }): [number, number] => [from, Math.max(to, from + 0.3)]), [seen]);
  const next = () => {
    const { play } = player.now();
    const at = lit.find((one) => one > play + 0.02) ?? lit[0];
    if (at === undefined) return;
    const match = shots.find(({ shot }) => shot.play === at)?.shot;
    go(onlyAfter(at), match ? { at: match.at, camera: match.camera } : null);
  };
  const pick = ({ shot }: Lane["shots"][number]) => {
    go(onlyAfter(shot.play), { at: shot.at, camera: shot.camera });
  };
  const nearest = (event: MouseEvent<HTMLDivElement>) => {
    if (shots.length === 0) return next();
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left + band.x;
    const away = ({ box }: Lane["shots"][number]) => Math.abs(box.x + box.w / 2 - x);
    pick(shots.reduce((best, one) => (away(one) < away(best) ? one : best)));
  };
  return (
    <Lit player={player} lit={lit} busy={busy} open={open}>
      {(state) => (
        <>
          <div className={`activity-band${state}`} style={boxed(band)} onClick={nearest} />
          <button
            type="button"
            className={`activity-camera${state}`}
            style={boxed(around(camera.x, camera.y, camera.r))}
            aria-label={about ? `${name}: ${about}` : name}
            title={name}
            disabled={lit.length === 0}
            onClick={next}
          >
            <Icon name="camera" />
          </button>
          <div className={`activity-lane-name is-${look}${state}`} style={boxed(label)} aria-hidden="true">
            <b>
              <Name oneLine={look === "above"}>{name}</Name>
            </b>
            {told && <span className="number">{about}</span>}
          </div>
          {shots.map((hung) => {
            const { shot, box, shown, reach } = hung;
            const now = current?.at === shot.at && current.camera === shot.camera;
            return (
              <Lit key={shot.key} player={player} lit={[shot.play]}>
                {(taken) => (
                  <button
                    type="button"
                    className={`${shown ? "activity-shot" : "activity-spot"}${taken}${now ? " is-shown" : ""}`}
                    style={{ ...boxed(box), "--reach": insetBy(reach) } as CSSProperties}
                    tabIndex={-1}
                    aria-label={`${name} ${exactClock(shot.at)}`}
                    aria-pressed={now}
                    onClick={() => pick(hung)}
                  >
                    {shown && shot.token && <Still picture={pictureKey(item.id, shot.token)} />}
                  </button>
                )}
              </Lit>
            );
          })}
        </>
      )}
    </Lit>
  );
}

function Lanes({ plan, story, pinned, ...rest }: Omit<LaneProps, "lane" | "current"> & { plan: Plan; story: IncidentStory; pinned: Pinned | null }) {
  const shot = useShown(rest.player, story, pinned);
  return plan.lanes.map((lane) => <LaneRow key={lane.track.key} lane={lane} current={shot?.camera === lane.track.id ? shot : null} {...rest} />);
}

function Ai({ plan, story, player, go }: Seeker & { plan: Plan; story: IncidentStory }) {
  const { looks, report, known, live } = story;
  const index = usePlaying(player, ({ play }) => looks.findLastIndex((look) => look.play <= play + JUST));
  const mood = usePlaying(player, ({ play, total }): OwlMood => {
    if (!known) return "scanning";
    if (looks.length === 0 && !report) return "asleep";
    const near = looks.some((look) => Math.abs(look.play - play) < NEARLY);
    if (near || (live && play >= total - EDGE)) return "searching";
    return index >= 0 ? "awake" : "scanning";
  });
  const look = looks[index];
  const next = () => {
    const { play } = player.now();
    const one = looks.find((other) => other.play > play + 0.02) ?? looks[0];
    if (one) go(onlyAfter(one.play));
  };
  const { side, ...box } = plan.looks;
  let title = "";
  if (known && looks.length === 0) title = report ? "No look recorded" : "Did not look";
  else if (known && !look) title = "Not yet";
  else if (look) title = looks.length > 1 ? `Look ${index + 1} of ${looks.length}` : report?.finished ? "First look" : "Look";
  return (
    <>
      <button type="button" className="activity-ai" style={boxed(plan.ai)} aria-label={`AI. ${title}`} disabled={looks.length === 0} onClick={next}>
        <Owl mood={mood} />
      </button>
      {box.h > 10 && (
        <div className={`activity-looks number is-${side}${box.h < 72 ? " is-short" : ""}`} style={boxed(box)}>
          <b>{title}</b>
          {look && <span>{exactClock(look.at)}</span>}
          {look && side !== "under" && (report?.finished ? <span>Report took over</span> : <ThreatChip threat={look.threat} />)}
        </div>
      )}
    </>
  );
}

function Summary({ height, children }: { height: number; children: string }) {
  const text = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const around = text.current?.parentElement;
    if (!text.current || !around) return;
    const { lineHeight } = getComputedStyle(text.current);
    const room = around.getBoundingClientRect().bottom - text.current.getBoundingClientRect().top;
    text.current.style.webkitLineClamp = String(Math.max(1, Math.floor(room / (parseFloat(lineHeight) || room) + 0.05)));
  }, [height, children]);
  return (
    <span className="activity-summary">
      <span ref={text}>{children}</span>
    </span>
  );
}

function ReportCard({ plan, story, player, go }: Seeker & { plan: Plan; story: IncidentStory }) {
  const { report } = story;
  const index = usePlaying(player, ({ play }) => report?.steps.findLastIndex((step) => step.play <= play + JUST) ?? -1);
  if (!report || !plan.report) return null;
  const { finished, threat, steps, summary } = report;
  const { h } = plan.report;
  const next = () => {
    const { play } = player.now();
    const step = steps.find((one) => one.play > play + 0.02) ?? steps[0];
    if (step) go(onlyAfter(step.play));
  };
  const size = h < 104 ? "tiny" : h < 126 ? "small" : h < 150 ? "low" : h < 210 ? "medium" : "large";
  return (
    <button type="button" className={`activity-report is-${size}`} style={boxed(plan.report)} onClick={next}>
      <span className="activity-card-head">
        <Icon name="report" />
        Report
        {finished && <small>Time not recorded</small>}
      </span>
      {finished ? <ThreatChip threat={threat} /> : <b>Being written</b>}
      {steps.length > 0 && (
        <span className="activity-steps">
          {steps.map((_, at) => (
            <i key={at} className={at <= index ? "is-on" : undefined} />
          ))}
        </span>
      )}
      {steps.length > 0 && <span className="activity-step">{steps[index]?.text}</span>}
      {size === "large" && <Summary height={h}>{summary}</Summary>}
    </button>
  );
}

function AnswerCard({ plan, story, item, player, go }: Seeker & { plan: Plan; story: IncidentStory; item: IncidentItem }) {
  const { reply, question } = useReply(item);
  const { show } = usePlaceActions();
  const { answer: given, live, started } = story;
  const { h } = plan.answer;
  const docked = plan.docked !== null;
  const size = docked ? " is-docked" : h < 82 ? " is-small" : "";
  const head = (
    <span className="activity-card-head">
      <Icon name="user" />
      Answer
      {!docked && <small className="number">{given ? (given.at === null ? "Time not recorded" : `${shortDate(given.at) === shortDate(started) ? "" : `${shortDate(given.at)} `}${exactClock(given.at)}`) : "None yet"}</small>}
    </span>
  );
  if (!given && !docked) {
    return (
      <div className={`activity-answer is-open${size}`} style={boxed(plan.answer)}>
        {head}
        <AnswerButtons wide answer={null} onAnswer={reply} />
        {question}
      </div>
    );
  }
  if (!given) {
    return (
      <button type="button" className={`activity-answer is-open${size}`} style={boxed(plan.answer)} aria-label={live ? "Answer: none yet. Open the incident" : "No answer yet. Open the incident to answer"} onClick={() => show(item.id)}>
        <span className="activity-card-head">Answer</span>
        <b>None yet</b>
      </button>
    );
  }
  const { verdict, at, lit } = given;
  return (
    <Lit player={player} lit={[lit ?? 0]}>
      {(state) => (
        <button type="button" className={`activity-answer is-${verdict}${size}${state}`} style={boxed(plan.answer)} disabled={lit === null} onClick={() => go(onlyAfter(lit as number))}>
          {head}
          <b>
            {!docked && <Icon name={verdict === "confirmed" ? "flag" : "check"} />}
            {VERDICTS[verdict]}
          </b>
          {docked && <small className="number">{at === null ? "Time not recorded" : exactClock(at)}</small>}
        </button>
      )}
    </Lit>
  );
}

function useAnsweredAt(id: string, detail: IncidentDetail | null): IncidentDetail | null {
  const { given } = useAnswers();
  const mine = given.get(id);
  const verdict = mine && mine.state !== "failed" && !mine.settled ? mine.verdict : null;
  const at = mine ? Math.round((mine.until - UNDO_MS) / 1000) : 0;
  return useMemo(() => (detail && verdict ? { ...detail, responses: [...detail.responses, { response: verdict, at, by: null }] } : detail), [detail, verdict, at]);
}

export default function IncidentDiagram({ item, detail: read, now, player, from, still }: IncidentDiagramProps) {
  const [box, room] = useRoom();
  const [pinned, setPinned] = useState<Pinned | null>(from);
  const detail = useAnsweredAt(item.id, read);
  const story = useMemo(() => tellIncident(item, detail, now), [item, detail, now]);
  const plan = useMemo(() => arrangeIncident(story, room), [story, room]);
  const scene = useMemo(() => sceneOfIncident(story, plan), [story, plan]);
  const lines = useMemo(() => readIncident(story), [story]);
  const loaded = useRef<{ map: TimeMap; answered: boolean; read: boolean } | null>(null);
  const { map, live, stops } = story;

  useLayoutEffect(() => {
    const before = loaded.current;
    const tape = { total: map.total, stops: stops.map(({ play }) => play), live };
    const { play, playing } = player.now();
    const lit = story.answer?.lit ?? null;
    if (from && !(before?.read ?? false)) player.load(tape, Math.min(map.total, map.toPlay(from.at) + from.inside), false);
    else if (!before) player.load(tape, still ? map.total : 0, false);
    else if (lit !== null && !before.answered && !still && read !== null) player.load(tape, Math.max(0, lit - RUN_UP), true);
    else player.load(tape, still && play >= player.now().total ? map.total : carried(before.map, map, play, live), playing);
    loaded.current = { map, answered: lit !== null || read === null, read: read !== null };
  }, [player, map, live, stops, story.answer, read, from, still]);

  const onMove = useCallback(() => setPinned(null), []);
  useWheel(player, box, onMove);
  const onLeave = useLeft(player, activityAddress(item.id), map, pinned?.camera ?? null, { path: incidentAddress(item.id), live });
  const go = (play: number, pin: Pinned | null = null) => {
    setPinned(pin);
    player.seek(play);
  };
  const seeker = { player, go };
  const rowAt = useCallback(
    (play: number) => {
      const laneOf = (at: number) => {
        const shown = shotOf(story, momentAt(story, at), pinned)?.camera;
        return story.tracks.findIndex(({ id }) => id === shown);
      };
      const begun = ({ lit }: IncidentStory["tracks"][number]) => lit[0] <= play + JUST;
      const rows = [laneOf(play), laneOf(play + LEAD), story.tracks.findLastIndex((track) => begun(track) && play <= track.end)].filter((row) => row >= 0);
      return rows.length > 0 ? rows : [story.tracks.findLastIndex(begun)].filter((row) => row >= 0);
    },
    [story, pinned],
  );
  const edge = map.toPlay(map.last);
  const apart = (play: number, before?: number) => before === undefined || (play - before) / map.total > APART;
  const alarms = story.sources.flatMap(({ key, name, kind, at }) => (kind === "alarm" && at !== null ? [{ key, name, play: map.toPlay(at) }] : [])).sort((a, b) => a.play - b.play);
  const marks = (
    <>
      <Waits map={map} room={room} />
      {story.tracks.flatMap(({ key, seen }) => seen.map(({ from: at, to }, index) => <Mark key={`${key}-${index}`} map={map} kind="seen" at={at} to={to} />))}
      {story.moments.map(({ at, play }) => <Mark key={at} map={map} kind="moment" at={play} />)}
      {alarms.map(({ key, name, play }, index) => (
        <Mark key={key} map={map} kind="alarm" icon={apart(play, alarms[index - 1]?.play) ? "siren" : undefined} title={name} at={play} />
      ))}
      {story.looks.map(({ at, play }, index) => <Mark key={`${at}-${index}`} map={map} kind="look" title="The AI looked" at={play}>
          {apart(play, story.looks[index - 1]?.play) && <b>AI</b>}
        </Mark>)}
      {story.answer && story.answer.lit !== null && <Mark map={map} kind={story.answer.verdict} icon={story.answer.verdict === "confirmed" ? "flag" : "check"} title={VERDICTS[story.answer.verdict]} at={story.answer.lit} />}
    </>
  );
  const ends = (
    <>
      <Ai plan={plan} story={story} {...seeker} />
      <ReportCard plan={plan} story={story} {...seeker} />
      <AnswerCard plan={plan} story={story} item={item} {...seeker} />
    </>
  );
  const clocks = plan.clocks.map(({ x, y, text, note }) => (
    <span key={text} className={note ? "activity-time is-note number" : "activity-time number"} style={{ left: x, top: y }} aria-hidden={!note}>
      {text}
    </span>
  ));
  const monitor = <Monitor item={item} story={story} player={player} pinned={pinned} plan={plan} onLeave={onLeave} />;
  const sources = plan.sources.map((placed) => <SourceCard key={placed.source.key} placed={placed} {...seeker} />);
  const hub = plan.hub && (
    <Lit player={player} lit={[story.opened]}>
      {(state) =>
        plan.hub && (
          <>
            <button
              type="button"
              className={`activity-hub${story.alarm ? " is-alarm" : ""}${state}`}
              style={boxed(around(plan.hub.x, plan.hub.y, plan.hub.r))}
              aria-label={`Incident ${exactClock(story.started)}`}
              onClick={() => go(onlyAfter(story.opened))}
            >
              <Icon name={story.alarm ? "siren" : "activity"} />
            </button>
            {plan.hub.told && (
              <span className="activity-hub-text number" style={{ left: plan.hub.x, top: plan.hub.y - plan.hub.r }} aria-hidden="true">
                <b>Incident</b>
                {exactClock(story.started)}
              </span>
            )}
          </>
        )
      }
    </Lit>
  );
  const drawing = (
    <Drawing player={player} scene={scene} still={still} chosen={null}>
      {hub}
      <Lanes plan={plan} story={story} item={item} pinned={pinned} {...seeker} />
    </Drawing>
  );
  const fixed = (
    <>
      {monitor}
      {sources}
      {clocks}
      {ends}
    </>
  );
  const { docked } = plan;
  return (
    <>
      <div ref={box} className={`activity-main is-${plan.shape}${docked?.tight ? " is-tight" : ""}`}>
        <Reading label="What happened" lines={lines} />
        {docked ? (
          <>
            {docked.trunk.map(({ box: piece, tone, lit }, index) => (
              <Lit key={index} player={player} lit={[lit]}>
                {(state) => <i className={`activity-trunk${state}`} data-tone={tone} style={boxed(piece)} />}
              </Lit>
            ))}
            {fixed}
            {docked.wire && <i className="activity-wire" style={boxed(docked.wire)} />}
            <Scroller player={player} view={docked.view} rows={docked.rows} rowAt={rowAt} still={still} label="Cameras">
              {drawing}
            </Scroller>
          </>
        ) : (
          <div className="activity-scroll">
            {drawing}
            {fixed}
          </div>
        )}
      </div>
      <Bar player={player} still={still} map={map} timeAt={(play) => (live && play >= edge ? { at: now, now: true } : { at: map.toTime(play), now: false })} marks={marks} onMove={onMove} />
    </>
  );
}
