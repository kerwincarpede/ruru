import { useCallback, useEffect, useRef, useState } from "react";
import { cameraLabel } from "../app/frigate";
import { analyseRecentEvents, deleteSecurityReport, exportSecurityReport, securityReport, securityReports, type ReportItem, type SecurityAgent } from "../app/api";
import { wholeNumber } from "./reportDraft";
import { LEVELS, message, when } from "./securityText";

/** How often the list is read again while a report is on its way. */
const REFRESH_MS = 3000;
/** How long a report that was asked for is looked out for before it is listed. */
const EXPECT_MS = 15_000;

/** A report as its own page. It cannot run scripts or load anything. */
export function ReportFrame({ title, html }: { title: string; html: string }) {
  return <iframe className="report-frame" title={title} sandbox="" srcDoc={html} />;
}

function level(report: ReportItem): string {
  if (!report.finished) return "Writing…";
  return report.threat ? LEVELS[report.threat] : "Not assessed";
}

/** What **Cameras to analyse** calls a choice. Cameras go by their own names. */
function targetLabel(target: string): string {
  return target === "All cameras" || target.startsWith("Group: ") ? target : cameraLabel(target);
}

/** Saves `html` as a file on the computer or phone the browser runs on. */
function download(title: string, html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `Ruru ${title.replace(/[^\p{L}\p{N}]+/gu, " ").trim()}.html`;
  link.click();
  // The browser reads it after the click.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The saved reports, and a report on recent events. */
export default function SecurityReports({ agent, remote = false }: { agent: SecurityAgent; remote?: boolean }) {
  const Section = remote ? "h2" : "h4";
  const [reports, setReports] = useState<ReportItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ report: ReportItem; html: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [target, setTarget] = useState(agent.report.target);
  const [minutes, setMinutes] = useState(String(agent.report.minutes));
  const [expecting, setExpecting] = useState(false);
  const active = useRef(true);

  const refresh = useCallback(
    () =>
      securityReports()
        .then((found) => active.current && setReports(found))
        .catch((error: unknown) => active.current && setProblem(message(error))),
    [],
  );

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);

  // The list is read again only while something is on its way.
  const writing = expecting || (reports?.some((report) => !report.finished) ?? false);
  useEffect(() => {
    if (!writing) return;
    const interval = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [writing, refresh]);
  useEffect(() => {
    if (!expecting) return;
    const wait = window.setTimeout(() => setExpecting(false), EXPECT_MS);
    return () => window.clearTimeout(wait);
  }, [expecting]);

  const attempt = async (work: () => Promise<void>) => {
    setProblem(null);
    setNotice(null);
    try {
      await work();
    } catch (error) {
      setProblem(message(error));
    }
  };
  const analyse = () =>
    attempt(async () => {
      const chosen = wholeNumber(minutes, 1, 60);
      if (chosen === null) throw new Error("Choose from 1 to 60 minutes.");
      await analyseRecentEvents(target, chosen);
      setNotice("The security agent is making the report. It appears in the list.");
      setExpecting(true);
    });
  const open = (report: ReportItem) =>
    attempt(async () => {
      const html = await securityReport(report.id);
      setDeleting(null);
      setOpened({ report, html });
    });
  const save = ({ id, title }: ReportItem) =>
    attempt(async () => {
      if (remote) return download(title, await securityReport(id));
      setNotice(`Saved as ${await exportSecurityReport(id)}`);
    });
  const remove = (id: string) =>
    attempt(async () => {
      await deleteSecurityReport(id);
      setDeleting(null);
      setOpened(null);
      setNotice("Deleted.");
      await refresh();
    });

  const exporting = remote ? "Download" : "Export as HTML";
  const actions = (report: ReportItem) => {
    const name = `${report.title}, ${when(report.created)}`;
    return deleting === report.id ? (
      <>
        <span>Delete it with its pictures?</span>
        <button type="button" className="report-delete" aria-label={`Delete now: ${name}`} onClick={() => void remove(report.id)}>
          Delete
        </button>
        <button type="button" aria-label={`Keep: ${name}`} onClick={() => setDeleting(null)}>
          Keep
        </button>
      </>
    ) : (
      <>
        {opened === null && (
          <button type="button" aria-label={`Open: ${name}`} disabled={!report.finished} onClick={() => void open(report)}>
            Open
          </button>
        )}
        <button type="button" aria-label={`${exporting}: ${name}`} disabled={!report.finished} onClick={() => void save(report)}>
          {exporting}
        </button>
        <button type="button" aria-label={`Delete: ${name}`} onClick={() => setDeleting(report.id)}>
          Delete
        </button>
      </>
    );
  };

  return (
    <section className="settings-section" aria-labelledby="security-reports-title">
      <Section id="security-reports-title">Reports</Section>
      {opened ? (
        <>
          <div className="report-actions">
            <button
              type="button"
              onClick={() => {
                setOpened(null);
                setDeleting(null);
              }}
            >
              Back to reports
            </button>
            {actions(opened.report)}
          </div>
          <ReportFrame title={opened.report.title} html={opened.html} />
        </>
      ) : (
        <>
          <span className="field-hint">Written when an incident ends, or when you ask. Each has a summary, a timeline and pictures.</span>
          {reports?.length === 0 && <p className="security-state">No reports yet.</p>}
          {reports !== null && reports.length > 0 && (
            <ul className="report-list" aria-label="Reports">
              {reports.map((report) => (
                <li key={report.id}>
                  <div className="report-about">
                    <span className="report-title">{report.title}</span>
                    <span className="field-hint">
                      {when(report.created)} · {level(report)}
                    </span>
                  </div>
                  <div className="report-actions">{actions(report)}</div>
                </li>
              ))}
            </ul>
          )}
          <div className="field-row report-recent">
            <div className="field field-grow">
              <label className="field-label" htmlFor="report-target">
                Cameras to analyse
              </label>
              <select id="report-target" value={target} onChange={(event) => setTarget(event.target.value)}>
                {agent.report.targets.map((choice) => (
                  <option key={choice} value={choice}>
                    {targetLabel(choice)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field field-port">
              <label className="field-label" htmlFor="report-minutes">
                Minutes
              </label>
              <input id="report-minutes" type="text" inputMode="numeric" value={minutes} autoComplete="off" onChange={(event) => setMinutes(event.target.value)} />
            </div>
            <button type="button" disabled={!agent.enabled || !agent.running} onClick={() => void analyse()}>
              Analyse recent events
            </button>
          </div>
          {(!agent.enabled || !agent.running) && <span className="field-hint">Turn on the security agent and save to analyse recent events.</span>}
        </>
      )}
      <div aria-live="polite">{notice && <p className="security-state report-notice">{notice}</p>}</div>
      {problem && (
        <p className="test-failed" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
