import "./incident.css";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { IncidentDetail } from "../app/api";
import { lasting, moment, span } from "../app/times";
import { useAccess } from "./access";
import { INCIDENTS } from "./address";
import { announce } from "./announce";
import Answer from "./Answer";
import { arrivedByNext } from "./arrival";
import { SETTLED_MS, useDetails } from "./details";
import { news, unfinished } from "./following";
import { NARROW, PHONE, useHeight, useMedia, useNow } from "./hooks";
import Icon from "./Icon";
import { alarmLine, cameraNames } from "./incidentData";
import { makeScale, type Pointed } from "./lanes";
import Lanes from "./Lanes";
import Log from "./Log";
import PageLink from "./PageLink";
import Progress from "./Progress";
import Report from "./Report";
import { useSteady } from "./steady";
import { ItemThreat } from "./Threat";
import { useTitle } from "./title";
import Transport, { Strip } from "./Transport";
import { LIVE_MS, useLive } from "./useLive";
import Viewer from "./Viewer";
import { useWalk } from "./walk";
import { useWatching, type Watching } from "./watching";

function Back() {
  if (useAccess() === "incident") return null;
  return (
    <PageLink to={INCIDENTS} className="incident-back">
      <Icon name="previous" />
      <span>Incidents</span>
    </PageLink>
  );
}

const TABS = [
  { tab: "report", title: "Report" },
  { tab: "log", title: "Timeline" },
] as const;

type Tab = (typeof TABS)[number]["tab"];

const hasDiagram = ({ report }: IncidentDetail) => Boolean(report?.finished && report.threat && report.diagram?.steps.length);

function useKeys(watching: Watching): void {
  const latest = useRef(watching);
  useEffect(() => {
    latest.current = watching;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target?.closest("input, select, textarea, video, [role=dialog], [role=tablist]") || document.querySelector("[aria-modal=true]")) return;
      const { look, clip, go, step, toggle, stop } = latest.current;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        if (event.shiftKey) go(look.at + direction, "step", { camera: look.camera });
        else step(direction);
      } else if (event.key === "k" || (event.key === " " && !target?.closest("button, a"))) toggle();
      else if (event.key === "Escape" && clip) stop();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

interface PageProps {
  incident: IncidentDetail;
  read: number;
  error: string | null;
  replace: (incident: IncidentDetail) => void;
  onDeleted: () => void;
}

function Page({ incident, read, error, replace, onDeleted }: PageProps) {
  const { started, ended } = incident;
  const alarm = alarmLine(incident);
  const coming = unfinished(incident);
  const now = useNow(coming);
  const narrow = useMedia(NARROW);
  const watching = useWatching(incident, now);
  const [grew] = useState(coming);
  const phone = useMedia(PHONE);
  const walk = useWalk(incident, watching);
  const [stage, stageHeight] = useHeight(0);
  const [bar, barHeight] = useHeight(108);
  const [tab, setTab] = useState<Tab>("report");
  const [zoom, setZoom] = useState(1);
  const [fold, setFold] = useState(true);
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useKeys(watching);
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    asked.current = false;
    document.querySelector<HTMLElement>(".diagram-walk")?.focus({ preventScroll: true });
  }, [walk.walking, tab]);
  const view = useSteady(incident, grew);
  useEffect(() => {
    if (arrivedByNext()) title.current?.focus();
  }, []);

  const told = useRef(incident);
  useEffect(() => {
    const text = news(told.current, incident);
    told.current = incident;
    if (text) announce(text);
  }, [incident]);

  const quiet = makeScale(incident, now, 1000, true).stretches.some((stretch) => stretch.quiet);
  const shared = { incident, watching, onPoint: setPointed };
  const when = ended === null ? `${moment(started)}, still going on, ${lasting(now - started)} so far` : `${span(started, ended)}, ${lasting(ended - started)}`;
  const show = (next: Tab) => {
    if (next !== tab) walk.stop();
    setTab(next);
  };
  const dock = (
    <section className="incident-dock" aria-label="Lanes">
      <Transport incident={incident} watching={watching} narrow={narrow} zooming={phone ? null : { zoom, onZoom: setZoom, folded: quiet ? fold : null, onFold: () => setFold((on) => !on) }} />
      {!phone && <Lanes incident={incident} watching={watching} now={now} zoom={zoom} onZoom={setZoom} fold={fold} pointed={pointed} onAssessment={(index) => watching.go(incident.assessments[index].at, "step")} />}
    </section>
  );
  return (
    <article className={`incident${incident.pictures.length === 0 && !coming ? " has-no-pictures" : ""}${grew ? " is-grown" : ""}`} style={{ "--stage": `${stageHeight}px`, "--answer": `${barHeight}px` } as CSSProperties}>
      <header className="incident-head">
        <Back />
        <h1 ref={title} tabIndex={-1}>
          {incident.title}
        </h1>
        <p className="incident-when">
          <ItemThreat item={incident} />
          <span className="muted">
            {when}
            <span className="incident-where">. {cameraNames(incident.cameras) || "No camera"}</span>
          </span>
        </p>
        {alarm && <p className="muted">{alarm}</p>}
      </header>
      <Answer incident={incident} replace={replace} onDeleted={onDeleted} bar={bar} />
      <div className="incident-watch">
        <div className="incident-pin">
          <section ref={stage} className={`incident-stage${narrow ? "" : " is-aside"}`} aria-label="Pictures and clips">
            <Viewer incident={incident} watching={watching} coming={coming} />
            {incident.pictures.length + incident.events.length > 0 && <Strip incident={incident} watching={watching} now={now} narrow={narrow} />}
          </section>
          {!narrow && dock}
        </div>
      </div>
      <section className="incident-panel" aria-label="Report and timeline">
        <Progress incident={incident} now={now} error={error} read={read} grew={grew} />
        <div className="incident-bar">
          <div className="incident-tabs" role="tablist">
            {TABS.map((item) => (
              <button
                key={item.tab}
                type="button"
                role="tab"
                id={`tab-${item.tab}`}
                aria-controls="incident-view"
                aria-selected={tab === item.tab}
                tabIndex={tab === item.tab ? 0 : -1}
                onClick={() => show(item.tab)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  const other = tab === "report" ? "log" : "report";
                  show(other);
                  document.getElementById(`tab-${other}`)?.focus();
                }}
              >
                {item.title}
              </button>
            ))}
          </div>
          {narrow && hasDiagram(incident) && (
            <button
              type="button"
              className="browser-button incident-how"
              onClick={() => {
                asked.current = true;
                setTab("report");
                walk.begin();
              }}
            >
              <Icon name="play" />
              How it happened
            </button>
          )}
        </div>
        <div key={tab} ref={view} className={`incident-view${coming ? " is-coming" : ""}`} id="incident-view" role="tabpanel" tabIndex={0} aria-labelledby={`tab-${tab}`}>
          {narrow && tab === "log" && dock}
          {tab === "report" ? <Report {...shared} walk={walk} /> : <Log {...shared} narrow={narrow} />}
        </div>
      </section>
    </article>
  );
}

export default function Incident({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const details = useDetails();
  const load = useCallback(() => details.load(id), [details, id]);
  const [settled, setSettled] = useState(false);
  const { value: incident, at, error, replace } = useLive(load, settled ? SETTLED_MS : LIVE_MS, true);
  const over = incident !== null && !unfinished(incident);
  if (over !== settled) setSettled(over);
  useTitle(incident?.title ?? "Incident");
  if (incident) return <Page incident={incident} read={at} error={error} replace={(next) => {
        details.replace(next);
        replace(next);
      }} onDeleted={onDeleted} />;
  return (
    <div className="page">
      <Back />
      <h1>Incident</h1>
      {error ? (
        <p className="test-failed" role="alert">
          {error}
        </p>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </div>
  );
}
