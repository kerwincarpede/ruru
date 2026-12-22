import "./incidents.css";
import "./home.css";
import { useEffect } from "react";
import { ruruStatus, type AppInfo, type IncidentItem, type Settings } from "../app/api";
import Owl from "../app/Owl";
import { checkForUpdate } from "../app/updates";
import { incidentAddress, INCIDENTS } from "./address";
import DayBand from "./DayBand";
import { lookAt } from "./gaze";
import { camerasOnWall, statusRows, wallPlays, type Release, type Row } from "./health";
import { useNow } from "./hooks";
import { cameraNames, waits } from "./incidentData";
import IncidentRow, { Picture } from "./IncidentRow";
import { useLit } from "./lit";
import PageLink from "./PageLink";
import { useSaved } from "./saved";
import { Busy, ItemThreat } from "./Threat";
import { moment, span } from "./times";
import { useLive } from "./useLive";

/** How often the status is read again. */
export const STATUS_MS = 5000;
/** How long an update check counts, so that an old answer never stays up. */
export const RELEASE_MS = 10 * 60 * 1000;
/** How many incidents Home lists, and how many more without an answer it names. */
const RECENT = 3;

/** The incident to answer first, and the others without an answer. */
function Unanswered({ item, others }: { item: IncidentItem; others: IncidentItem[] }) {
  const going = item.ended === null;
  const when = going ? `Since ${moment(item.started).replace("Today ", "")}` : span(item.started, item.ended ?? item.started);
  // The owl looks at what needs an answer.
  useEffect(() => lookAt(document.querySelector(".hero-picture")), [item.id]);
  return (
    <section className={`home-hero${going ? " is-going" : ""}`} aria-label="Unanswered incident">
      <PageLink extra to={incidentAddress(item.id)} className="hero-picture">
        {!item.picture && item.doing?.what === "pictures" ? (
          <span className="is-missing">
            <Owl mood="searching" />
            Getting the first picture…
          </span>
        ) : (
          <Picture item={item} className="hero-image" />
        )}
      </PageLink>
      <div className="hero-text">
        <p className="hero-tags">
          <ItemThreat item={item} />
          {going && <span className="now">Happening now</span>}
          <Busy item={item} />
        </p>
        <h2>{item.title}</h2>
        {item.summary && <p>{item.summary}</p>}
        <p className="muted">
          {when}. {item.cameras.length > 0 && `${cameraNames(item.cameras)}. `}You have not responded yet
        </p>
        <PageLink to={incidentAddress(item.id)} className="browser-button is-primary">
          See what happened
        </PageLink>
      </div>
      {others.length > 0 && (
        <div className="hero-others">
          <h3>{others.length} more without an answer</h3>
          <ul>
            {others.slice(0, RECENT).map((other) => (
              <li key={other.id}>
                <PageLink to={incidentAddress(other.id)} incident={other.id} className="hero-other">
                  <Picture item={other} className="hero-other-picture" />
                  <span>
                    <b>{other.title}</b>
                    <small>{moment(other.started)}</small> <ItemThreat item={other} />
                  </span>
                </PageLink>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function StatusRow({ row }: { row: Row }) {
  return (
    <li className={row.problem ? "is-problem" : undefined}>
      {row.to ? <PageLink to={row.to}>{row.name}</PageLink> : <span>{row.name}</span>}
      <span>
        {row.problem && <i aria-hidden="true">!</i>}
        {row.value}
      </span>
    </li>
  );
}

/** What is wrong, each with where to put it right. */
function Problems({ rows }: { rows: Row[] }) {
  return (
    <ul className="problems" aria-label="Problems">
      {rows.map((row) => (
        <li key={row.name}>
          <b>{row.name}</b>
          <span>{row.value}</span>
          {row.to && (
            <PageLink to={row.to} className="browser-button" label={`Open ${row.name} settings`}>
              Open settings
            </PageLink>
          )}
        </li>
      ))}
    </ul>
  );
}

interface HomeProps {
  settings: Settings;
  info: AppInfo;
  /** Frigate answers, as far as is known. */
  reachable: boolean;
  release: Release | null;
  onRelease: (release: Release) => void;
}

/** Home: whether everything is well, and what needs an answer. */
export default function Home({ settings, info, reachable, release, onRelease }: HomeProps) {
  const agent = info.securityAgent;
  const channel = settings.updateChannel;
  const { value: status, at: statusAt, error: statusError } = useLive(ruruStatus, STATUS_MS);
  const { items: incidents, error: incidentsError } = useSaved();
  const { lit, watch } = useLit();
  const now = useNow(true);

  // The status is read while the page is in view, so its time tells when the
  // last check is too old.
  const installed = status?.version;
  const current = release?.channel === channel && release.installed === installed && statusAt * 1000 - release.at < RELEASE_MS ? release : null;
  const checked = current !== null;
  useEffect(() => {
    if (!installed || checked) return;
    let stopped = false;
    const found = (version: Release["version"]) => {
      if (!stopped) onRelease({ channel, installed, at: Date.now(), version });
    };
    checkForUpdate().then(
      (update) => found(update?.version ?? null),
      () => found(undefined),
    );
    return () => {
      stopped = true;
    };
  }, [channel, installed, checked, onRelease]);

  const waiting = incidents?.filter(waits) ?? [];
  // What goes on now comes first, then the newest.
  const first = waiting.find((item) => item.ended === null) ?? waiting[0];
  const rows = status ? statusRows(status, settings, info, reachable, current) : [];
  const problems = rows.filter((row) => row.problem);
  const error = statusError ?? incidentsError;
  let heading = "Checking on Ruru…";
  if (problems.length > 0 || error) heading = "Ruru needs attention";
  else if (status) heading = "Ruru is running";
  const well = status !== null && wallPlays(status) && problems.length === 0 && !error && incidents !== null && !first;
  const last = incidents?.find((item) => !item.recent);

  return (
    <div className="page home" {...watch}>
      <header className="page-head">
        <h1>{heading}</h1>
        {status && (
          <p className="muted">
            {camerasOnWall(status)}
            {well && ". Everything is well"}
          </p>
        )}
      </header>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      {problems.length > 0 && <Problems rows={problems} />}
      {agent && incidents && (
        <>
          {first ? (
            <Unanswered item={first} others={waiting.filter((item) => item !== first)} />
          ) : (
            <section className="home-quiet" aria-label="Incidents without an answer">
              <Owl mood={problems.length > 0 || error ? "puzzled" : "awake"} />
              <div>
                <h2>Nothing needs your answer</h2>
                <p className="muted">{last ? `Last incident: ${moment(last.started)}` : "There have been no incidents."}</p>
              </div>
            </section>
          )}
          <section className="home-day" aria-labelledby="home-day">
            <h2 id="home-day">Last 24 hours</h2>
            <DayBand items={incidents} now={now} lit={lit} />
          </section>
        </>
      )}
      <div className={agent ? "home-columns" : "home-columns is-single"}>
        {agent && (
          <section aria-labelledby="home-recent">
            <h2 id="home-recent">Recent incidents</h2>
            {incidents?.length === 0 && <p className="muted">Nothing has happened yet.</p>}
            {incidents && incidents.length > 0 && (
              <>
                <ul className="items" aria-labelledby="home-recent">
                  {incidents.slice(0, RECENT).map((item) => (
                    <IncidentRow key={item.id} item={item} lit={lit === item.id} dated />
                  ))}
                </ul>
                <PageLink to={INCIDENTS} className="text-link">
                  All incidents
                </PageLink>
              </>
            )}
          </section>
        )}
        <section aria-labelledby="home-status">
          <h2 id="home-status">Status</h2>
          <ul className="home-status" aria-labelledby="home-status">
            {rows.map((row) => (
              <StatusRow key={row.name} row={row} />
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
