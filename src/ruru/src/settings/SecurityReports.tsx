import { useCallback, useEffect, useRef, useState } from "react";
import { cameraLabel } from "../app/frigate";
import { moment } from "../app/times";
import { analyseRecentEvents, deleteSecurityReport, exportSecurityReport, securityReport, securityReports, type ReportItem, type SecurityAgent } from "../app/api";
import { wholeNumber } from "./reportDraft";
import { LEVELS, message } from "./securityText";

const REFRESH_MS = 3000;
const EXPECT_MS = 15_000;

export function ReportFrame({ title, html }: { title: string; html: string }) {
  return <iframe className="report-frame" title={title} sandbox="" srcDoc={html} />;
}

function level(report: ReportItem): string {
  if (!report.finished) return "Writing…";
  return report.threat ? LEVELS[report.threat] : "Not assessed";
}

function targetLabel(target: string): string {
  return target === "All cameras" || target.startsWith("Group: ") ? target : cameraLabel(target);
}

function download(title: string, html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `Ruru ${title.replace(/[^\p{L}\p{N}]+/gu, " ").trim()}.html`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const FIRST = 5;

interface SecurityReportsProps {
  agent: SecurityAgent;
  keepDays: string;
  invalid: string | undefined;
  onKeepDays: (days: string) => void;
  onReports: (reports: ReportItem[]) => void;
  remote?: boolean;
}

export default function SecurityReports({ agent, keepDays, invalid, onKeepDays, onReports, remote = false }: SecurityReportsProps) {
  const Sub = remote ? "h3" : "h5";
  const [reports, setReports] = useState<ReportItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ report: ReportItem; html: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [target, setTarget] = useState(agent.report.target);
  const [minutes, setMinutes] = useState(String(agent.report.minutes));
  const [expecting, setExpecting] = useState(false);
  const [all, setAll] = useState(false);
  const active = useRef(true);

  const refresh = useCallback(
    () =>
      securityReports()
        .then((found) => {
          if (!active.current) return;
          setReports(found);
          onReports(found);
        })
        .catch((error: unknown) => active.current && setProblem(message(error))),
    [onReports],
  );

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);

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
    const name = `${report.title}, ${moment(report.created)}`;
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
        <button type="button" className="report-remove" aria-label={`Delete: ${name}`} onClick={() => setDeleting(report.id)}>
          Delete
        </button>
      </>
    );
  };

  const messages = (
    <>
      <div aria-live="polite">{notice && <p className="security-state report-notice">{notice}</p>}</div>
      {problem && (
        <p className="test-failed" role="alert">
          {problem}
        </p>
      )}
    </>
  );
  if (opened) {
    return (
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
        {messages}
        <ReportFrame title={opened.report.title} html={opened.html} />
      </>
    );
  }
  const running = agent.enabled && agent.running;
  const listed = all ? reports : reports?.slice(0, FIRST);
  return (
    <>
      {reports?.length === 0 && <p className="security-state">No reports yet. One is written when an incident ends, or when you ask.</p>}
      {listed && listed.length > 0 && (
        <ul className="report-list" aria-label="Reports">
          {listed.map((report) => (
            <li key={report.id}>
              <div className="report-about">
                <span className="report-title">{report.title}</span>
                <span className="field-hint">
                  {moment(report.created)} · {level(report)}
                </span>
              </div>
              <div className="report-actions">{actions(report)}</div>
            </li>
          ))}
        </ul>
      )}
      {reports && reports.length > FIRST && (
        <div className="report-actions">
          <button type="button" aria-expanded={all} onClick={() => setAll((now) => !now)}>
            {all ? "Show fewer" : `Show all ${reports.length}`}
          </button>
        </div>
      )}
      {messages}
      <div className="settings-part">
        <Sub>Make one now</Sub>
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
              Last minutes
            </label>
            <input id="report-minutes" type="text" inputMode="numeric" value={minutes} autoComplete="off" onChange={(event) => setMinutes(event.target.value)} />
          </div>
          <button type="button" disabled={!running} onClick={() => void analyse()}>
            Analyse recent events
          </button>
        </div>
        {!running && <p className="field-hint">Turn on the security agent and save first.</p>}
      </div>
      <div className="settings-part">
        <div className="field">
          <label className="field-label" htmlFor="report-keep">
            Days to keep
          </label>
          <input
            id="report-keep"
            className="report-days"
            type="text"
            inputMode="numeric"
            aria-describedby="report-keep-hint"
            aria-invalid={invalid === "report-keep" || undefined}
            value={keepDays}
            autoComplete="off"
            onChange={(event) => onKeepDays(event.target.value)}
          />
          <span id="report-keep-hint" className="field-hint">
            From 1 to 365. Older incidents are deleted with their reports and pictures.
          </span>
        </div>
      </div>
    </>
  );
}
