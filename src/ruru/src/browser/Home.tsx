import "./incidents.css";
import "./home.css";
import { useEffect, useRef, useState } from "react";
import { ruruStatus, type AppInfo, type IncidentItem, type Settings } from "../app/api";
import Owl from "../app/Owl";
import { checkForUpdate } from "../app/updates";
import { incidentAddress, INCIDENTS, settingsAddress } from "./address";
import Answer, { UndoBar } from "./QuickAnswer";
import { lastDay } from "./bands";
import DayBand from "./DayBand";
import { lookAt } from "./gaze";
import Harmless from "./Harmless";
import { camerasOnWall, statusRows, type Release, type Row } from "./health";
import { useMedia, useNow } from "./hooks";
import { cameraNames, waits } from "./incidentData";
import Icon from "./Icon";
import IncidentRow, { Picture } from "./IncidentRow";
import { useLit } from "./lit";
import PageLink from "./PageLink";
import { useSaved } from "./saved";
import { useNear, useSteady } from "./settled";
import { Answered, Busy, ItemThreat } from "./Threat";
import { lasting, moment, span } from "../app/times";
import { byUrgency, clearable, counted, harmless, headline, stillGoing } from "./triage";
import { useLive } from "./useLive";

export const STATUS_MS = 5000;
export const RELEASE_MS = 10 * 60 * 1000;
const ROOMY = "(min-width: 1024px)";
const RECENT = 3;
const WAITING = 4;

function Focus({ item, now, onGiven }: { item: IncidentItem; now: number; onGiven: () => void }) {
  const [asked, setAsked] = useState<string | null>(null);
  const going = item.ended === null;
  const when = going ? `Since ${moment(item.started).replace("Today ", "").replace("Yesterday", "yesterday")}, ${lasting(now - item.started)} so far` : span(item.started, item.ended ?? item.started);
  const to = incidentAddress(item.id);
  const safe = harmless(item) && !going;
  const look = (
    <PageLink to={to} className={`browser-button answer-look${safe ? "" : " is-primary"}`}>
      See what happened
    </PageLink>
  );
  useEffect(() => lookAt(document.querySelector(".focus-picture")), [item.id]);
  return (
    <section className={`home-focus is-${item.threat ?? "unknown"}${going ? " is-going" : ""}${safe ? " is-safe" : ""}`} aria-label="Unanswered incident">
      <PageLink extra to={to} className="focus-picture">
        {!item.picture && item.doing?.what === "pictures" ? (
          <span className="is-missing">
            <Owl mood="searching" />
            Getting the first picture…
          </span>
        ) : (
          <Picture item={item} className="focus-image" />
        )}
      </PageLink>
      <div className="focus-text">
        <p className="focus-tags">
          {going && <span className="now">Happening now</span>}
          <ItemThreat item={item} />
          <Busy item={item} />
        </p>
        <div className="focus-words">
          <h2 id="focus" tabIndex={-1}>
            {item.title}
          </h2>
          {item.summary && <p className="focus-summary">{item.summary}</p>}
          <p className="muted">
            {when}
            {item.cameras.length > 0 && `. ${cameraNames(item.cameras)}`}
          </p>
        </div>
        <Answer key={item.id} item={item} asking={asked === item.id} onAsking={(asking) => setAsked(asking ? item.id : null)} main onGiven={onGiven}>
          {look}
        </Answer>
      </div>
    </section>
  );
}

function StillGoing({ items, now }: { items: IncidentItem[]; now: number }) {
  return (
    <ul className="home-live" aria-label="Still going on">
      {items.map((item) => (
        <li key={item.id}>
          <PageLink to={incidentAddress(item.id)} incident={item.id} className={`live-link is-${item.threat ?? "unknown"}`}>
            <Picture item={item} className="live-picture" />
            <span className="live-words">
              <b>{item.title}</b>
              <span className="focus-tags">
                <span className="now">Now</span>
                <ItemThreat item={item} />
                <Answered item={item} />
                <span className="soft live-time">{lasting(now - item.started)} so far</span>
              </span>
            </span>
            <Icon name="next" />
          </PageLink>
        </li>
      ))}
    </ul>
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

const NONE: IncidentItem[] = [];

interface HomeProps {
  settings: Settings;
  info: AppInfo;
  reachable: boolean;
  release: Release | null;
  onRelease: (release: Release) => void;
}

export default function Home({ settings, info, reachable, release, onRelease }: HomeProps) {
  const agent = info.securityAgent;
  const channel = settings.updateChannel;
  const { value: status, at: statusAt, error: statusError } = useLive(ruruStatus, STATUS_MS);
  const { items: incidents, error: incidentsError } = useSaved();
  const { lit, watch } = useLit();
  const now = useNow(true);
  const roomy = useMedia(ROOMY);
  const near = useNear();
  const { steady: waiting } = useSteady(incidents ? byUrgency(incidents) : NONE, near);
  const left = useRef<string | null>(null);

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

  const rows = status ? statusRows(status, settings, info, reachable, current) : [];
  const problems = rows.filter((row) => row.problem);
  const error = statusError ?? incidentsError;
  const watching = agent && status?.agent?.enabled !== false;
  const said = agent && incidents ? headline(incidents, now) : null;
  const wrong = problems.length > 0 || error !== null;

  let title = "Checking on Ruru…";
  let text = "";
  let calm = false;
  if (said?.urgent) ({ title, text } = said);
  else if (wrong) title = "Ruru needs attention";
  else if (status && !agent) [title, text] = ["Ruru is running", camerasOnWall(status)];
  else if (status && !watching) [title, text] = ["Nobody is watching", "The security agent is off, so nothing the cameras see is checked."];
  else if (status && said) ({ title, text, calm } = said);

  const clear = waiting.filter(clearable);
  const pile = clear.length > 1;
  const ranked = pile ? waiting.filter((item) => !clearable(item)) : waiting;
  const [first, ...others] = ranked;
  const live = incidents?.filter(stillGoing) ?? NONE;
  const recent = incidents?.filter((item) => !waits(item) && !stillGoing(item)).slice(0, RECENT) ?? [];
  const top = first?.id ?? null;
  useEffect(() => {
    if (left.current === null || left.current === top) return;
    left.current = null;
    (document.getElementById("focus") ?? document.getElementById("home"))?.focus({ preventScroll: true });
  }, [top]);
  const next = () => {
    left.current = top;
  };
  const start = () => document.getElementById("home")?.focus({ preventScroll: true });

  let health = "Checking…";
  if (status && problems.length > 0) health = counted(problems.length, "thing needs attention", "things need attention");
  else if (status) health = current?.version ? `${current.version} is ready to install` : camerasOnWall(status);

  return (
    <div className="page home" {...watch}>
      <header className={`page-head home-head${calm ? " is-calm" : ""}`}>
        {calm && <Owl mood="awake" />}
        <div>
          <h1 id="home" tabIndex={-1}>
            {title}
          </h1>
          {error ? (
            <p className="test-failed" role="alert">
              {error}
            </p>
          ) : (
            <p className="muted">{text}</p>
          )}
          {status && agent && !watching && (
            <PageLink to={settingsAddress("security-agent")} className="text-link">
              Security agent settings
            </PageLink>
          )}
        </div>
      </header>
      {agent && !first && live.length > 0 && <StillGoing items={live} now={now} />}
      {!first && problems.length > 0 && <Problems rows={problems} />}
      {agent && (
        <>
          <UndoBar all onUndone={start} />
          <div className={`home-top${first && (pile || live.length > 0 || others.length > 0 || problems.length > 0) ? " has-queue" : ""}`}>
            {first && (
              <div className="home-lead">
                <Focus item={first} now={now} onGiven={next} />
              </div>
            )}
            <div className="home-queue">
              {first && live.length > 0 && <StillGoing items={live} now={now} />}
              {first && problems.length > 0 && <Problems rows={problems} />}
              <Harmless items={waiting} main={!first} onCleared={start} />
              {others.length > 0 && (
                <section className="home-others" aria-labelledby="home-others">
                  <h2 id="home-others">Also waiting for you</h2>
                  <ul className="items" aria-labelledby="home-others">
                    {others.slice(0, WAITING).map((item) => (
                      <IncidentRow key={item.id} item={item} lit={lit === item.id} dated together />
                    ))}
                  </ul>
                  {others.length > WAITING && (
                    <PageLink to={INCIDENTS} className="text-link">
                      {`${others.length - WAITING} more`}
                    </PageLink>
                  )}
                </section>
              )}
            </div>
          </div>
          {incidents && lastDay(incidents, now).length > 0 && (
            <section className="home-day" aria-labelledby="home-day">
              <h2 id="home-day">Last 24 hours</h2>
              <DayBand items={incidents} now={now} lit={lit} />
            </section>
          )}
        </>
      )}
      <div className={recent.length > 0 ? "home-columns" : "home-columns is-single"}>
        {recent.length > 0 && (
          <section aria-labelledby="home-recent">
            <h2 id="home-recent">Earlier</h2>
            <ul className="items" aria-labelledby="home-recent">
              {recent.map((item) => (
                <IncidentRow key={item.id} item={item} lit={lit === item.id} dated />
              ))}
            </ul>
            <PageLink to={INCIDENTS} className="text-link">
              All incidents
            </PageLink>
          </section>
        )}
        <details className="home-health" open={problems.length > 0 || !agent || roomy}>
          <summary>
            <h2 id="home-status">Status</h2>
            <span className="muted">{health}</span>
          </summary>
          <ul className="home-status" aria-labelledby="home-status">
            {rows.map((row) => (
              <StatusRow key={row.name} row={row} />
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
