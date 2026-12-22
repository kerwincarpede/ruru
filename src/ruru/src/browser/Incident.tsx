import "./incident.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteSecurityReport, respondToIncident, securityIncident, type IncidentDetail, type Verdict } from "../app/api";
import { SignedOut } from "../app/bridge";
import Dialog from "../app/Dialog";
import { message } from "../settings/securityText";
import { INCIDENTS, incidentAt, openPath } from "./address";
import { announce } from "./announce";
import { news, unfinished } from "./following";
import { gesture } from "./gaze";
import { NARROW, useMedia, useNow } from "./hooks";
import Icon from "./Icon";
import { cameraNames, reportAddress, VERDICTS } from "./incidentData";
import { makeScale, type Pointed } from "./lanes";
import Lanes from "./Lanes";
import Log from "./Log";
import PageLink from "./PageLink";
import Progress from "./Progress";
import Report from "./Report";
import { ItemThreat } from "./Threat";
import { lasting, moment, span } from "./times";
import Transport, { Readout, Then } from "./Transport";
import { LIVE_MS, useLive } from "./useLive";
import Viewer from "./Viewer";
import { useWatching, type Watching } from "./watching";

/** How often an incident that is over is read again. */
const SETTLED_MS = 15_000;

const back = (
  <PageLink to={INCIDENTS} className="incident-back">
    <Icon name="previous" />
    <span>Incidents</span>
  </PageLink>
);

/** The buttons beside the title, or along the bottom of a phone. */
function Actions({ incident, replace, onDeleted, onFailure }: { incident: IncidentDetail; replace: (incident: IncidentDetail) => void; onDeleted: () => void; onFailure: (text: string | null) => void }) {
  const { id } = incident;
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [more, setMore] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menu.current?.contains(event.target as Node)) setMore(false);
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, [more]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    onFailure(null);
    try {
      await work();
    } catch (problem) {
      if (!(problem instanceof SignedOut)) onFailure(message(problem));
    }
    setBusy(false);
  };
  const respond = (response: Verdict) =>
    act(async () => {
      replace(await respondToIncident(id, response));
      gesture(true);
      announce(VERDICTS[response]);
    });
  const remove = () =>
    act(async () => {
      setDeleting(false);
      await deleteSecurityReport(id);
      // Another page may have opened since.
      if (incidentAt(window.location.pathname) !== id) return;
      onDeleted();
      openPath(INCIDENTS);
    });
  const verdict = (response: Verdict, ask: string) => {
    const given = incident.response === response;
    return (
      <button type="button" className={`browser-button${given ? " is-given" : ""}`} aria-pressed={given} disabled={busy} onClick={() => !given && void respond(response)}>
        {given && <Icon name="tick" />}
        {given ? VERDICTS[response] : ask}
      </button>
    );
  };
  return (
    <div className="incident-actions">
      <div className="incident-answer" role="group" aria-label="Your answer">
        {verdict("confirmed", "Confirm")}
        {verdict("dismissed", "Dismiss")}
      </div>
      <div ref={menu} className={`incident-more${more ? " is-open" : ""}`}>
        <button type="button" className="browser-button is-square" aria-label="More" aria-expanded={more} onClick={() => setMore((now) => !now)}>
          <Icon name="more" />
        </button>
        <div className="incident-extra">
          <a className="browser-button" href={reportAddress(id)} download>
            Export
          </a>
          {incident.ended !== null && (
            <button type="button" className="browser-button is-danger" disabled={busy} onClick={() => setDeleting(true)}>
              Delete
            </button>
          )}
        </div>
      </div>
      {deleting && (
        <Dialog title="Delete this incident?" className="incident-delete" onClose={() => setDeleting(false)}>
          <p>Its pictures and report are deleted from Ruru’s computer. This can’t be undone. Frigate keeps its own recordings.</p>
          <div className="dialog-actions">
            <button type="button" className="browser-button" data-autofocus onClick={() => setDeleting(false)}>
              Keep it
            </button>
            <button type="button" className="browser-button is-danger" onClick={() => void remove()}>
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

const TABS = [
  { tab: "report", title: "Report" },
  { tab: "log", title: "Timeline" },
] as const;

/** Moves through the incident with the keyboard, wherever the page has it. */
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
  /** When it was last read, and why it could not be since. */
  read: number;
  error: string | null;
  replace: (incident: IncidentDetail) => void;
  onDeleted: () => void;
}

function Page({ incident, read, error, replace, onDeleted }: PageProps) {
  const { started, ended } = incident;
  const coming = unfinished(incident);
  const now = useNow(coming);
  const narrow = useMedia(NARROW);
  const watching = useWatching(incident, now);
  const [tab, setTab] = useState<"report" | "log">("report");
  const [zoom, setZoom] = useState(1);
  const [fold, setFold] = useState(true);
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useKeys(watching);

  const told = useRef(incident);
  useEffect(() => {
    const text = news(told.current, incident);
    told.current = incident;
    if (text) announce(text);
  }, [incident]);

  const quiet = makeScale(incident, now, 1000, true).stretches.some((stretch) => stretch.quiet);
  const line = <Progress incident={incident} now={now} error={error} read={read} />;
  const shared = { incident, watching, onPoint: setPointed };
  const when = ended === null ? `${moment(started)}, still going on, ${lasting(now - started)} so far` : `${span(started, ended)}, ${lasting(ended - started)}`;
  return (
    <article className={`incident${incident.pictures.length === 0 && !coming ? " has-no-pictures" : ""}${watching.playing || watching.through ? " is-playing" : ""}`}>
      <header className="incident-head">
        {back}
        <div className="incident-title">
          <h1>{incident.title}</h1>
          <ItemThreat item={incident} />
          <p className="muted">
            {when}
            <span>. {cameraNames(incident.cameras) || "No camera"}</span>
          </p>
        </div>
        <Actions incident={incident} replace={replace} onDeleted={onDeleted} onFailure={setFailure} />
      </header>
      {failure && (
        <p className="incident-failure" role="alert">
          {failure}
        </p>
      )}
      <div className="incident-work">
        <section className="incident-stage" aria-label="Pictures and clips">
          <Viewer incident={incident} watching={watching} coming={coming} />
          {narrow && (
            <>
              <div className="incident-caption">
                <Readout incident={incident} watching={watching} now={now} />
                <span className="then">
                  <Then incident={incident} at={watching.look.at} />
                </span>
              </div>
              {line}
            </>
          )}
        </section>
        <section className="incident-panel" aria-label="Report and timeline">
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
                onClick={() => setTab(item.tab)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  const other = tab === "report" ? "log" : "report";
                  setTab(other);
                  document.getElementById(`tab-${other}`)?.focus();
                }}
              >
                {item.title}
              </button>
            ))}
          </div>
          {!narrow && line}
          <div key={tab} className={`incident-view${coming ? " is-coming" : ""}`} id="incident-view" role="tabpanel" tabIndex={0} aria-labelledby={`tab-${tab}`}>
            {tab === "report" ? <Report {...shared} /> : <Log {...shared} narrow={narrow} />}
          </div>
        </section>
      </div>
      <section className="incident-dock" aria-label="Lanes">
        <Transport incident={incident} watching={watching} now={now} narrow={narrow} zoom={zoom} onZoom={setZoom} folded={quiet ? fold : null} onFold={() => setFold((on) => !on)} />
        <Lanes
          incident={incident}
          watching={watching}
          now={now}
          zoom={zoom}
          onZoom={setZoom}
          fold={fold}
          pointed={pointed}
          onAssessment={(index) => watching.go(incident.assessments[index].at, "step")}
        />
      </section>
    </article>
  );
}

/** The incident called `id`, which follows along while there is more to come. */
export default function Incident({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const load = useCallback(() => securityIncident(id), [id]);
  const [settled, setSettled] = useState(false);
  const { value: incident, at, error, replace } = useLive(load, settled ? SETTLED_MS : LIVE_MS, true);
  const title = incident?.title;
  const over = incident !== null && !unfinished(incident);
  if (over !== settled) setSettled(over);
  useEffect(() => {
    document.title = `${title ?? "Incident"} · Ruru`;
  }, [title]);
  if (incident) return <Page incident={incident} read={at} error={error} replace={replace} onDeleted={onDeleted} />;
  return (
    <div className="page">
      {back}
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
