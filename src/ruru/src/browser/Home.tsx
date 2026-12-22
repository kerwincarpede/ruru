import "./incidents.css";
import "./home.css";
import { useEffect } from "react";
import { ruruStatus, securityIncidents, type AppInfo, type IncidentItem, type Settings } from "../app/api";
import { checkForUpdate } from "../app/updates";
import { LEVELS } from "../settings/securityText";
import { incidentAddress, INCIDENTS } from "./address";
import { camerasOnWall, statusRows, wallPlays, type Release, type Row } from "./health";
import { Item } from "./Incidents";
import PageLink from "./PageLink";
import { moment } from "./times";
import { LIVE_MS, useLive } from "./useLive";

/** How often the status is read again. */
export const STATUS_MS = 5000;
/** How long an update check counts, so that an old answer never stays up. */
export const RELEASE_MS = 10 * 60 * 1000;
/** How many incidents Home lists. */
const RECENT = 3;

const noIncidents = () => Promise.resolve<IncidentItem[]>([]);

/** The newest incident without an answer. */
function Unanswered({ item }: { item: IncidentItem }) {
  return (
    <section className={`home-now is-${item.threat ?? "unknown"}`} aria-label="Unanswered incident">
      <div>
        <b>
          {item.threat ? LEVELS[item.threat] : "Not assessed"}: {item.title}
        </b>
        <p>
          {moment(item.started)}. {item.ended === null ? "Happening now, and you" : "You"} have not responded yet
        </p>
      </div>
      <PageLink to={incidentAddress(item.id)} className="browser-button is-primary">
        See what happened
      </PageLink>
    </section>
  );
}

function StatusRow({ row }: { row: Row }) {
  return (
    <li className={row.problem ? "is-problem" : undefined}>
      {row.to ? <PageLink to={row.to}>{row.name}</PageLink> : <span>{row.name}</span>}
      <span>{row.value}</span>
    </li>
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
  const { value: incidents, error: incidentsError } = useLive(agent ? securityIncidents : noIncidents, LIVE_MS);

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

  const unanswered = incidents?.find((item) => !item.recent && item.response === null);
  const rows = status ? statusRows(status, settings, info, reachable, current) : [];
  const problem = rows.some((row) => row.problem);
  const error = statusError ?? incidentsError;
  let heading = "Checking on Ruru…";
  if (problem || error) heading = "Ruru needs attention";
  else if (status) heading = "Ruru is running";
  const well = status !== null && wallPlays(status) && !problem && !error && incidents !== null && !unanswered;

  return (
    <div className="incidents home">
      <h1>{heading}</h1>
      {status && (
        <p className="incident-note">
          {camerasOnWall(status)}
          {well && ". Everything is well"}
        </p>
      )}
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      {unanswered && <Unanswered item={unanswered} />}
      <div className={agent ? "incident-columns" : undefined}>
        {agent && (
          <section aria-labelledby="home-recent">
            <h2 id="home-recent">Recent incidents</h2>
            {incidents?.length === 0 && <p className="incident-note">Nothing has happened yet.</p>}
            {incidents && incidents.length > 0 && (
              <>
                <ul className="incident-list" aria-labelledby="home-recent">
                  {incidents.slice(0, RECENT).map((item) => (
                    <Item key={item.id} item={item} />
                  ))}
                </ul>
                <PageLink to={INCIDENTS} className="home-all">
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
