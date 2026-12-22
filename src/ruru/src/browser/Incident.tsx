import { useCallback, useEffect, useRef, useState } from "react";
import { deleteSecurityReport, respondToIncident, securityIncident, type Cite, type IncidentDetail, type IncidentEvent, type Statement, type Verdict } from "../app/api";
import { fileReady, Gone, SignedOut } from "../app/bridge";
import Dialog from "../app/Dialog";
import { cameraLabel } from "../app/frigate";
import { message } from "../settings/securityText";
import { INCIDENTS, incidentAt, openPath } from "./address";
import { cameraNames, clipAddress, eventFor, extent, levelLabel, pictureAddress, playOf, position, reportAddress, timeline, VERDICTS, type Entry } from "./incidentData";
import { ThreatTag } from "./Incidents";
import PageLink from "./PageLink";
import { clock, exactClock, moment, span } from "./times";
import { LIVE_MS, useLive } from "./useLive";

/** How often an incident that is over is read again. */
const SETTLED_MS = 15_000;

/** What the viewer shows: a picture by its token, or an event's clip. */
type Shown = { picture: string } | { clip: IncidentEvent; play: number };

const CONFIDENCE = { low: "not very confident", medium: "fairly confident", high: "very confident" };
const unfinished = (incident: IncidentDetail) => incident.ended === null || !incident.report?.finished;

function Clip({ address, label }: { address: string; label: string }) {
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<{ text: string; gone?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const asked = new AbortController();
    fileReady(address, asked.signal).then(
      () => setReady(true),
      (error: unknown) => {
        if (!asked.signal.aborted && !(error instanceof SignedOut)) setFailure({ text: message(error), gone: error instanceof Gone });
      },
    );
    return () => asked.abort();
  }, [address, attempt]);
  if (failure) {
    return (
      <div className="incident-screen is-message">
        <p role="alert">{failure.text}</p>
        {!failure.gone && (
          <button
            type="button"
            className="browser-button"
            onClick={() => {
              setReady(false);
              setFailure(null);
              setAttempt((now) => now + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  if (!ready) {
    return (
      <p className="incident-screen is-message" role="status">
        Getting the clip from Frigate…
      </p>
    );
  }
  return <video className="incident-screen" src={address} aria-label={label} controls autoPlay muted playsInline onError={() => setFailure({ text: "This browser can’t play the clip." })} />;
}

/** The incident called `id`, which follows along while it is open. */
export default function Incident({ id }: { id: string }) {
  const load = useCallback(() => securityIncident(id), [id]);
  const [settled, setSettled] = useState(false);
  const { value: incident, at: now, error, replace } = useLive(load, settled ? SETTLED_MS : LIVE_MS);
  const [chosen, setChosen] = useState<Shown | null>(null);
  const [marked, setMarked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const title = incident?.title;
  const over = incident !== null && !unfinished(incident);
  if (over !== settled) setSettled(over);
  useEffect(() => {
    document.title = `${title ?? "Incident"} · Ruru`;
  }, [title]);

  const back = (
    <PageLink to={INCIDENTS} className="incident-back">
      <span aria-hidden="true">‹ </span>Incidents
    </PageLink>
  );
  if (!incident) {
    return (
      <div className="incidents">
        {back}
        <h1>Incident</h1>
        {error ? (
          <p className="test-failed" role="alert">
            {error}
          </p>
        ) : (
          <p className="incident-note">Loading…</p>
        )}
      </div>
    );
  }

  const { pictures, events, report } = incident;
  const strip = extent(incident, now);
  // One deleted or not there yet gives way to the best one.
  const shown = chosen ?? { picture: incident.picture ?? "" };
  const picture = "picture" in shown ? (pictures.find((item) => item.token === shown.picture) ?? pictures[pictures.length - 1]) : undefined;
  // As it was when chosen: the events can come in another order later.
  const clip = "clip" in shown ? shown.clip : undefined;
  const playable = eventFor(events, picture);
  const numberOf = (token: string) => pictures.findIndex((item) => item.token === token) + 1;
  const byTime = events.map((_, index) => index).sort((a, b) => events[a].at - events[b].at);
  const ordered = timeline(incident);

  const show = (next: Shown) => {
    setChosen(next);
    // On a phone the viewer can be far above what was tapped.
    screen.current?.scrollIntoView?.({ block: "nearest" });
  };
  const showEvent = (index: number) => {
    setMarked(index);
    document.getElementById(`event-${index}`)?.focus();
  };
  const play = (index: number) => show({ clip: events[index], play: playOf(events[index], incident.ended) });

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (problem) {
      if (!(problem instanceof SignedOut)) setFailure(message(problem));
    }
    setBusy(false);
  };
  const respond = (response: Verdict) => act(async () => replace(await respondToIncident(id, response)));
  const remove = () =>
    act(async () => {
      setDeleting(false);
      await deleteSecurityReport(id);
      // Another page may have opened since.
      if (incidentAt(window.location.pathname) === id) openPath(INCIDENTS);
    });

  const cites = (all: Cite[]) =>
    all.map((cite) => {
      if ("event" in cite) {
        return (
          <button key={`event-${cite.event}`} type="button" className="incident-cite" onClick={() => showEvent(cite.event)}>
            Event {byTime.indexOf(cite.event) + 1}
          </button>
        );
      }
      const number = numberOf(cite.picture);
      return (
        number > 0 && (
          <button key={cite.picture} type="button" className="incident-cite" onClick={() => show(cite)}>
            Picture {number}
          </button>
        )
      );
    });
  const statements = (all: Statement[]) =>
    all.map((statement, index) => (
      <p key={index} className="incident-claim">
        {statement.text} {cites(statement.cites)}
      </p>
    ));

  const happened = () => {
    if (report?.finished && report.threat !== null) {
      return (
        <>
          {statements(report.summary)}
          {report.uncertainties.length > 0 && (
            <div className="incident-claim is-doubt">
              <p>Not certain:</p>
              <ul>
                {report.uncertainties.map((doubt) => (
                  <li key={doubt}>{doubt}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      );
    }
    const last = incident.assessments[incident.assessments.length - 1];
    const next = incident.ended === null ? "The report comes when the incident is over." : "The report is being written.";
    return (
      <>
        {last?.threat && (
          <p className="incident-claim">
            {last.seen} {cites(last.pictures.map((token) => ({ picture: token })))}
          </p>
        )}
        <p className="incident-claim is-doubt">{report?.finished ? `Not assessed: ${report.why} This does not mean it is safe. Look at the pictures yourself.` : next}</p>
      </>
    );
  };

  const line = ({ kind, index }: Entry) => {
    if (kind === "event") {
      const event = events[index];
      return (
        <span>
          {event.what}
          {event.camera && `, ${cameraLabel(event.camera)}`}{" "}
          {event.camera && (
            <button type="button" className="incident-cite" aria-label={`Play clip of event ${byTime.indexOf(index) + 1}`} onClick={() => play(index)}>
              Play clip
            </button>
          )}
        </span>
      );
    }
    if (kind === "assessment") {
      const { threat, title: said, seen, why } = incident.assessments[index];
      return (
        <span>
          AI: <b>{levelLabel(threat).toLowerCase()}</b>, {threat ? said || seen : why}
        </span>
      );
    }
    if (kind === "response") return <span>You answered: {VERDICTS[incident.responses[index].response].toLowerCase()}</span>;
    return <span>Nothing new, incident ended</span>;
  };

  const verdict = (response: Verdict, ask: string) => {
    const given = incident.response === response;
    return (
      <button type="button" className="browser-button" aria-pressed={given} disabled={busy} onClick={() => !given && void respond(response)}>
        {given ? VERDICTS[response] : ask}
      </button>
    );
  };

  return (
    <div className="incidents">
      {back}
      <div className="incident-head">
        <h1>{incident.title}</h1>
        <ThreatTag threat={incident.threat} />
      </div>
      <p className="incident-when">
        {incident.ended === null ? `${moment(incident.started)}, still going on` : span(incident.started, incident.ended)}. {cameraNames(incident.cameras)}
      </p>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <div className="incident-columns">
        <section aria-label="Pictures and clips">
          <div ref={screen} className="incident-viewer">
            {"clip" in shown ? (
              <>
                <Clip key={clipAddress(id, shown.clip, shown.play)} address={clipAddress(id, shown.clip, shown.play)} label={`Clip from ${cameraLabel(shown.clip.camera)}`} />
                <p className="incident-caption">
                  Clip: {cameraLabel(shown.clip.camera)}, {exactClock(shown.clip.at)}
                </p>
              </>
            ) : picture ? (
              <>
                <img className="incident-screen" src={pictureAddress(id, picture.token)} alt={`Picture ${numberOf(picture.token)}, ${cameraLabel(picture.camera)}`} />
                <p className="incident-caption">
                  Picture {numberOf(picture.token)}: {cameraLabel(picture.camera)}, {exactClock(picture.at)}
                </p>
              </>
            ) : (
              <p className="incident-screen is-message">There is no picture.</p>
            )}
          </div>
          {pictures.length > 0 && (
            <>
              {/* The pictures below do the same, one by one, for a keyboard or a screen reader. */}
              <div className="incident-track" aria-hidden="true">
                {events.map((event, index) => {
                  const left = position(event.at, strip);
                  return event.camera && <i key={index} style={{ left: `${left}%`, width: `${Math.max(1, position(event.until ?? strip.to, strip) - left)}%` }} />;
                })}
                {pictures.map((item) => (
                  <button key={item.token} type="button" tabIndex={-1} style={{ left: `${position(item.at, strip)}%` }} onClick={() => show({ picture: item.token })} />
                ))}
                <u style={{ left: `${position(picture?.at ?? clip?.at ?? strip.from, strip)}%` }} />
              </div>
              <div className="incident-scale">
                <span>{clock(strip.from)}</span>
                {playable !== null && <span>Shaded parts may have a clip</span>}
                <span>{clock(strip.to)}</span>
              </div>
              <div className="incident-thumbs">
                {pictures.map((item, index) => (
                  <button key={item.token} type="button" aria-pressed={picture?.token === item.token} aria-label={`Picture ${index + 1}, ${cameraLabel(item.camera)}, ${clock(item.at)}`} onClick={() => show({ picture: item.token })}>
                    <img src={pictureAddress(id, item.token)} alt="" loading="lazy" />
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="incident-actions">
            {playable !== null && (
              <button type="button" className="browser-button is-primary" onClick={() => play(playable)}>
                Play clip
              </button>
            )}
            {verdict("confirmed", "Confirm")}
            {verdict("dismissed", "Dismiss")}
            <a className="browser-button" href={reportAddress(id)} download>
              Export
            </a>
            {incident.ended !== null && (
              <button type="button" className="browser-button is-danger" disabled={busy} onClick={() => setDeleting(true)}>
                Delete
              </button>
            )}
          </div>
          {failure && (
            <p className="test-failed" role="alert">
              {failure}
            </p>
          )}
        </section>
        <div>
          <section>
            <h2>What happened</h2>
            {happened()}
          </section>
          {report?.finished && report.threat !== null && (
            <>
              {report.observations.length > 0 && (
                <section>
                  <h2>What the cameras recorded</h2>
                  {statements(report.observations)}
                </section>
              )}
              <section>
                <h2>What it probably means</h2>
                {statements(report.conclusions)}
                <p className="incident-note">
                  {report.confidence && `The AI is ${CONFIDENCE[report.confidence]}. `}Written by {report.model}. It can be wrong.
                </p>
              </section>
            </>
          )}
          <section>
            <h2>Timeline</h2>
            <ol className="incident-timeline">
              {ordered.map((entry) => (
                <li key={`${entry.kind}-${entry.index}`} id={`${entry.kind}-${entry.index}`} tabIndex={-1} className={entry.kind === "event" && entry.index === marked ? "is-marked" : undefined}>
                  <time dateTime={new Date(entry.at * 1000).toISOString()}>{clock(entry.at)}</time>
                  {line(entry)}
                </li>
              ))}
            </ol>
          </section>
          {incident.assessments.length > 0 && (
            <section>
              <h2>Assessments</h2>
              {incident.assessments.map((assessment, index) => (
                <article key={index} className="incident-claim">
                  <p className="incident-tags">
                    <ThreatTag threat={assessment.threat} />
                    <span className="incident-when">
                      {clock(assessment.at)}
                      {assessment.confidence && `, ${CONFIDENCE[assessment.confidence]}`}
                    </span>
                  </p>
                  <p>
                    {assessment.seen} {assessment.why} {cites(assessment.pictures.map((token) => ({ picture: token })))}
                  </p>
                  {assessment.model && <p className="incident-when">{assessment.model}</p>}
                </article>
              ))}
            </section>
          )}
        </div>
      </div>
      {deleting && (
        <Dialog title="Delete this incident?" className="incident-delete" onClose={() => setDeleting(false)}>
          <p>Its pictures and report are deleted from Ruru’s computer. This can’t be undone. Frigate keeps its own recordings.</p>
          <div className="incident-actions">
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
