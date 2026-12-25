import "./activity.css";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { cameraLabel } from "../../app/frigate";
import { clock, dateValue } from "../../app/times";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import { IconButton } from "../../ui/Button";
import Button from "../../ui/Button";
import CauseLines from "../../ui/CauseLines";
import Icon from "../../ui/Icon";
import { Names } from "../../ui/names";
import Segments from "../../ui/Segments";
import { SHEET_MS } from "../../ui/Sheet";
import State, { Loading } from "../../ui/State";
import { LiveTag } from "../../ui/ThreatChip";
import type { HandleProps } from "../../ui/useDrag";
import { activityAddress, dayAddress } from "../address";
import { namesIn, rang } from "../cause";
import { live } from "../checks";
import { useDetail, useDetailsOf } from "../details";
import { replacePath, visitNow } from "../history";
import { LiveOver } from "../home/LiveBar";
import { useMedia } from "../hooks";
import { usePlace } from "../incidents/usePlace";
import { useKeys } from "../keys";
import { useSaved } from "../saved";
import { useTitle } from "../title";
import { useAnswered } from "../useAnswer";
import DayDiagram from "./DayDiagram";
import IncidentDiagram from "./IncidentDiagram";
import { leftIn, type Left } from "./left";
import { createPlayer, type Player } from "./player";
import { shortDate } from "./reading";

export interface ActivityProps {
  incident: string | null;
  day: string | null;
  handle: HandleProps;
  onClose: () => void;
}

const REDUCED = "(prefers-reduced-motion: reduce)";
const PACE_MS = 5000;
const LONG = 58;

const noon = (day: string) => new Date(`${day}T12:00`).getTime() / 1000;
const some = (count: number, one: string) => (count === 1 ? `1 ${one}` : `${count} ${one}s`);

function usePace(on: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => document.hidden || setNow(Date.now() / 1000), PACE_MS);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function spaceToPlay({ currentTarget, target, nativeEvent }: MouseEvent<HTMLDivElement>): void {
  if ((nativeEvent as PointerEvent).pointerType !== "mouse" || !currentTarget.contains(target as Node)) return;
  currentTarget.querySelector<HTMLElement>(".activity-play")?.focus({ preventScroll: true });
}

interface FrameProps {
  incident?: string;
  title: string;
  about: ReactNode;
  mode: "incident" | "day";
  earlier: { label: string; go: (() => void) | null };
  later: { label: string; go: (() => void) | null };
  onMode: () => void;
  handle: HandleProps;
  onClose: () => void;
  children: ReactNode;
}

function Frame({ incident, title, about, mode, earlier, later, onMode, handle, onClose, children }: FrameProps) {
  useKeys({ ArrowUp: () => later.go?.(), ArrowDown: () => earlier.go?.() }, { over: true });
  return (
    <div className={`activity is-${mode}`} onClick={spaceToPlay}>
      <LiveOver besides={incident} />
      <header className="activity-head handle" {...handle}>
        <IconButton className="activity-close" icon="chevron-down" label="Close Activity" hint="Close (Esc)" kind="flat" onClick={onClose} />
        <div className="activity-title">
          <h1 className={title.length > LONG ? "is-long" : undefined}>{title}</h1>
          <p>{about}</p>
        </div>
        <div className="activity-jumps">
          <IconButton icon="chevron-left" label={earlier.label} kind="flat" disabled={!earlier.go} onClick={() => earlier.go?.()} />
          <IconButton icon="chevron-right" label={later.label} kind="flat" disabled={!later.go} onClick={() => later.go?.()} />
        </div>
        <Segments
          className="activity-mode"
          label="Show"
          value={mode}
          options={[
            { value: "incident", label: "Incident" },
            { value: "day", label: "Whole day" },
          ]}
          onChange={onMode}
        />
      </header>
      {children}
    </div>
  );
}

function useStart(player: Player, ready: boolean, still: boolean): void {
  const [risen, setRisen] = useState(false);
  const [initial] = useState(() => player.touched());
  const started = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setRisen(true), SHEET_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (started.current || !risen || !ready || still) return;
    started.current = true;
    if (player.touched() === initial) player.play();
  }, [player, risen, ready, still, initial]);
}

function OneIncident({ item, player, from, still }: { item: IncidentItem; player: Player; from: Left | null; still: boolean }) {
  const { detail, error } = useDetail(item.id, !live(item) && item.doing === null);
  const now = usePace(live(item));
  const [left] = useState(() => leftIn(activityAddress(item.id)));
  useStart(player, detail !== null || error !== null, still || left !== null);
  return <IncidentDiagram item={item} detail={detail} now={now} player={player} from={left ?? from} still={still} />;
}

interface OneDayProps {
  path: string;
  inside: IncidentItem[];
  player: Player;
  first: string | null;
  still: boolean;
  onIncident: (id: string) => void;
  onCurrent: (id: string) => void;
}

function OneDay({ inside, player, ...rest }: OneDayProps) {
  const reads = useDetailsOf(inside.map(({ id }) => id));
  const now = usePace(inside.some(live));
  const [held, setHeld] = useState<ReadonlyMap<string, IncidentDetail | null>>(new Map());
  const settled = inside.every(({ id }) => reads.get(id)?.detail || reads.get(id)?.error);
  const found = (id: string) => reads.get(id)?.detail ?? null;
  if (settled && inside.some(({ id }) => held.get(id) !== found(id))) setHeld(new Map(inside.map(({ id }) => [id, found(id)])));
  const detailOf = useCallback((id: string) => held.get(id) ?? null, [held]);
  const [left] = useState(() => leftIn(rest.path));
  useStart(player, settled, rest.still || left !== null);
  return <DayDiagram inside={inside} detailOf={detailOf} now={now} player={player} from={left} {...rest} />;
}

export default function Activity({ incident, day, handle, onClose }: ActivityProps) {
  const { items, error } = useSaved();
  const place = usePlace();
  const still = useMedia(REDUCED);
  const [player] = useState(createPlayer);
  const current = useRef<string | null>(null);
  const [first, setFirst] = useState<string | null>(null);
  const found = items?.find(({ id }) => id === incident) ?? null;

  const [from] = useState<(Left & { id: string }) | null>(() => {
    const { item, moment, shot } = place;
    if (!item || !moment || !shot || item.id !== incident || visitNow().page !== "incidents") return null;
    const opening = !live(item) && moment.shots.some(({ token }) => token !== null && token === item.picture);
    return opening ? null : { id: item.id, at: moment.at, inside: 0, camera: shot.camera };
  });
  const others = useContext(Names);
  const names = useMemo(() => new Set([...others, ...(found ? [...namesIn([found]), ...found.cameras.map(cameraLabel)] : [])]), [others, found]);

  const days = useMemo(() => [...new Set((items ?? []).map(({ started }) => dateValue(started)))], [items]);
  const today = dateValue(usePace(incident === null));
  const date = day ?? today;
  const inside = useMemo(() => (items ?? []).filter(({ started }) => dateValue(started) === date), [items, date]);
  const toIncident = useCallback((id: string) => replacePath(activityAddress(id)), []);
  const toDay = (which: string) => {
    setFirst(null);
    replacePath(dayAddress(noon(which)));
  };
  const onCurrent = useCallback((id: string) => void (current.current = id), []);
  useTitle("Activity", true);

  const shared = { handle, onClose };
  if (incident) {
    const index = items?.findIndex(({ id }) => id === incident) ?? -1;
    const beside = (by: number) => {
      const next = index < 0 ? undefined : items?.[index + by];
      return next ? () => toIncident(next.id) : null;
    };
    const onMode = () => {
      if (!found) return;
      setFirst(found.id);
      replacePath(dayAddress(found.started));
    };
    return (
      <Names value={names}>
        <Frame
          incident={incident}
          {...shared}
          mode="incident"
          title={found?.title ?? "Activity"}
          about={
            found && (
              <>
                <CauseLines item={found} alarmsOnly oneLine />
                {live(found) && <LiveTag alarm={rang(found)} />}
                <span className="number">{`${shortDate(found.started)} ${clock(found.started)}`}</span>
              </>
            )
          }
          earlier={{ label: "Older incident", go: beside(1) }}
          later={{ label: "Newer incident", go: beside(-1) }}
          onMode={onMode}
        >
          {found ? <Answered key={found.id} item={found} player={player} from={from?.id === found.id ? from : null} still={still} /> : <Missing loading={items === null && !error} error={error} />}
        </Frame>
      </Names>
    );
  }
  const earlier = days.filter((one) => one < date).sort().at(-1);
  const later = days.filter((one) => one > date).sort()[0] ?? (date < today ? today : undefined);
  const alarms = inside.filter(rang).length;
  const newest = items?.[0];
  return (
    <Names value={names}>
      <Frame
        {...shared}
        mode="day"
        title={shortDate(noon(date))}
        about={
          items && (
            <>
              <span className="number">{inside.length === 0 ? "No incidents" : some(inside.length, "incident")}</span>
              {alarms > 0 && (
                <span className="cause is-alarm number">
                  <Icon name="siren" />
                  {some(alarms, "alarm")}
                </span>
              )}
            </>
          )
        }
        earlier={{ label: "Earlier day", go: earlier ? () => toDay(earlier) : null }}
        later={{ label: "Later day", go: later ? () => toDay(later) : null }}
        onMode={() => {
          const id = inside.some((item) => item.id === current.current) ? current.current : (inside.at(-1) ?? newest)?.id;
          if (id) toIncident(id);
        }}
      >
        {items && inside.length > 0 ? (
          <OneDay key={date} path={visitNow().path} inside={inside} player={player} first={first} still={still} onIncident={toIncident} onCurrent={onCurrent} />
        ) : items ? (
          <State mood="awake" title={date === today ? "Nothing has happened today" : "Nothing happened"}>
            {newest && (
              <Button iconAfter="chevron-right" onClick={() => toDay(earlier ?? dateValue(newest.started))}>
                {`See ${shortDate(noon(earlier ?? dateValue(newest.started))).replace("Yesterday", "yesterday")}`}
              </Button>
            )}
          </State>
        ) : (
          <Missing loading={!error} error={error} />
        )}
      </Frame>
    </Names>
  );
}

function Answered({ item, ...rest }: Parameters<typeof OneIncident>[0]) {
  return <OneIncident item={useAnswered(item)} {...rest} />;
}

function Missing({ loading, error }: { loading: boolean; error: string | null }) {
  if (loading) return <Loading />;
  return <State mood="puzzled" title={error ?? "This incident is not here any more"} alert />;
}

