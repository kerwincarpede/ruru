import "./details.css";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import { useReach } from "../../app/reach";
import { clock } from "../../app/times";
import { plainModels } from "../../settings/models";
import AnswerButtons from "../../ui/AnswerButtons";
import Button, { IconButton } from "../../ui/Button";
import { useAccess } from "../access";
import { announce } from "../announce";
import { toCheck } from "../checks";
import { news, unfinished } from "../following";
import { useVisit } from "../history";
import { VERDICTS } from "../incidentData";
import { usePlaceActions } from "../incidents/usePlace";
import { useSaved } from "../saved";
import { useAnswered } from "../useAnswer";
import { useReply } from "../useReply";
import Cost from "./Cost";
import Edge from "./Edge";
import Fold from "./Fold";
import More from "./More";
import Recorded from "./Recorded";
import Started from "./Started";
import Thoughts from "./Thoughts";
import { usePanel } from "./usePanel";
import { useSpot } from "./useSpot";
import { useSteady } from "./useSteady";

const ANSWERS = 2;

export interface DetailsProps {
  item: IncidentItem;
  detail: IncidentDetail | null;
  error: string | null;
  onReport: () => void;
  head?: ReactNode;
  spread?: boolean;
}

function Given({ detail }: { detail: IncidentDetail }) {
  const { responses } = detail;
  if (responses.length === 0) return null;
  const rows = [...responses].reverse().map(({ response, at, by }, index) => (
    <li key={index} className="number">
      {by ? `${by} answered` : "Answered"}: {VERDICTS[response].toLowerCase()}, {clock(at)}
    </li>
  ));
  return <Fold as="ul" label="Answers" most={ANSWERS} more={`Show all ${rows.length} answers`} rows={rows} />;
}

function Written({ detail }: { detail: IncidentDetail }) {
  const { report } = detail;
  if (!report?.finished || !report.model) return null;
  return (
    <p>
      Written by {plainModels(report.model)}
      {report.reviewer && `, checked by ${plainModels(report.reviewer)}`}
    </p>
  );
}

function Next({ id }: { id: string }) {
  const { items } = useSaved();
  const { show } = usePlaceActions();
  const place = items?.findIndex((item) => item.id === id) ?? -1;
  const waiting = [...(items ?? []).slice(place + 1), ...(items ?? []).slice(0, Math.max(0, place))].filter((item) => item.id !== id && toCheck(item));
  if (waiting.length === 0) return <p>Nothing else to check</p>;
  return (
    <Button kind="flat" iconAfter="chevron-right" onClick={() => show(waiting[0].id)}>
      Next to check
      <span className="visually-hidden">: {waiting[0].title}</span>
    </Button>
  );
}

function Foot({ item }: { item: IncidentItem }) {
  const now = useAnswered(item);
  const [here, setHere] = useState(false);
  const { reply, question } = useReply(now, () => setHere(true));
  return (
    <footer className="details-foot">
      {here && now.response !== null && <Next id={item.id} />}
      <AnswerButtons wide answer={now.response} onAnswer={reply} />
      {question}
    </footer>
  );
}

interface BodyProps {
  item: IncidentItem;
  detail: IncidentDetail | null;
  error: string | null;
  head: ReactNode;
  menu: boolean;
  columns: boolean;
  onReport: () => void;
  onShown: () => void;
}

const Body = memo(function Body({ item, detail, error, head, menu, columns, onReport, onShown }: BodyProps) {
  const { ok } = useReach();
  const admin = useAccess() === "admin";
  const scroller = useSteady(detail, detail !== null && unfinished(detail));
  useSpot(scroller, columns);
  const started = <Started item={item} />;
  const recorded = detail && <Recorded detail={detail} onShown={onShown} />;
  const thoughts = <Thoughts item={item} detail={detail} onReport={onReport} onShown={onShown} />;
  const end = detail && (
    <div className="details-end">
      {admin && <Cost detail={detail} />}
      <div className="details-fine">
        <Given detail={detail} />
        {admin && <Written detail={detail} />}
      </div>
      {menu && <More item={item} last />}
    </div>
  );
  return (
    <div ref={scroller} className="details-scroll">
      {head}
      {error && ok && (
        <p className="details-error" role="alert">
          {error}
        </p>
      )}
      <div className="details-columns">
        {columns ? (
          <>
            <div className="details-column">
              {started}
              {recorded}
            </div>
            <div className="details-column">
              {thoughts}
              {end}
            </div>
          </>
        ) : (
          <>
            {!head && started}
            {thoughts}
            {head && started}
            {recorded}
            {end}
          </>
        )}
      </div>
      {!detail && !error && (
        <p className="details-fine" role="status">
          Loading
        </p>
      )}
    </div>
  );
});

function useNews(detail: IncidentDetail | null): void {
  const last = useRef(detail);
  useEffect(() => {
    const before = last.current;
    last.current = detail;
    if (!before || !detail || before === detail || before.id !== detail.id) return;
    const said = news(before, detail);
    if (said) announce(said);
  }, [detail]);
}

export default function Details({ item, detail, error, onReport, head, spread = false }: DetailsProps) {
  const linked = useAccess() === "incident";
  const { report } = useVisit();
  const inline = Boolean(head);
  const settled = linked || inline;
  const { open, shows, sheet, phone, columns, foot, panel, close, reveal, className, style, handle } = usePanel({ linked, inline, spread, quiet: report });
  const act = useRef({ onReport, reveal });
  useEffect(() => {
    act.current = { onReport, reveal };
  });
  const [stable] = useState(() => ({ onReport: () => act.current.onReport(), onShown: () => act.current.reveal() }));
  useNews(detail);
  const own = detail?.id === item.id ? detail : null;
  return (
    <>
      <aside ref={panel} className={className} style={style} aria-label="Details" role={phone && sheet ? "dialog" : undefined} aria-modal={phone && sheet && open ? true : undefined} inert={!open || report} tabIndex={-1}>
        {shows && (
          <>
            {!settled && !sheet && <Edge />}
            {!settled && (
              <header className="details-head" {...handle}>
                <h2>Details</h2>
                {sheet && <More key={item.id} item={item} />}
                <IconButton icon="close" label="Close details" kind="flat" onClick={close} />
              </header>
            )}
            <Body key={`${item.id} body`} item={item} detail={own} error={error} head={head} menu={settled} columns={columns} {...stable} />
            {foot && <Foot key={`${item.id} foot`} item={item} />}
          </>
        )}
      </aside>
      {sheet && phone && open && <div className="details-scrim" onPointerDown={close} />}
    </>
  );
}
