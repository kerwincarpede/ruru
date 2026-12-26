import { useCallback, useEffect, useRef, useState } from "react";
import { cameraLabel } from "../app/frigate";
import { moment } from "../app/times";
import { analyseRecentEvents, deleteSecurityReport, exportSecurityReport, securityReport, securityReports, type ReportItem, type SecurityAgent } from "../app/api";
import Button from "../ui/Button";
import { wholeNumber } from "./reportDraft";
import { FieldRow, Row, SelectRow, Wrong } from "./rows";
import { LEVELS, message } from "./securityText";

const REFRESH_MS = 3000;
const EXPECT_MS = 15_000;

export function ReportFrame({ title, html }: { title: string; html: string }) {
  return <iframe className="settings-report-frame" title={title} sandbox="" srcDoc={html} />;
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
  onReports: (reports: ReportItem[]) => void;
  remote?: boolean;
}

export default function SecurityReports({ agent, onReports, remote = false }: SecurityReportsProps) {
  const [reports, setReports] = useState<ReportItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ report: ReportItem; html: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [target, setTarget] = useState(agent.report.target);
  const [minutes, setMinutes] = useState(String(agent.report.minutes));
  const [expecting, setExpecting] = useState(false);
  const [all, setAll] = useState(false);
  const pending = useRef<symbol | null>(null);

  const refresh = useCallback(() => {
    const request = Symbol();
    pending.current = request;
    return securityReports()
      .then(
        (found) => {
          if (pending.current !== request) return;
          setLoadError(null);
          setReports(found);
          onReports(found);
        },
        (error: unknown) => {
          if (pending.current === request) setLoadError(message(error));
        },
      )
      .finally(() => {
        if (pending.current === request) pending.current = null;
      });
  }, [onReports]);

  useEffect(() => {
    void refresh();
    return () => {
      pending.current = null;
    };
  }, [refresh]);

  const writing = expecting || (reports?.some((report) => !report.finished) ?? false);
  useEffect(() => {
    if (!writing) return;
    const interval = window.setInterval(() => {
      if (!pending.current) void refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [writing, refresh]);
  useEffect(() => {
    if (!expecting) return;
    const wait = window.setTimeout(() => setExpecting(false), EXPECT_MS);
    return () => window.clearTimeout(wait);
  }, [expecting]);

  const attempt = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      await work();
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(false);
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
        <Button kind="danger" disabled={busy} aria-label={`Delete now: ${name}`} onClick={() => void remove(report.id)}>
          Delete
        </Button>
        <Button disabled={busy} aria-label={`Keep: ${name}`} onClick={() => setDeleting(null)}>
          Keep
        </Button>
      </>
    ) : (
      <>
        {opened === null && (
          <Button aria-label={`Open: ${name}`} disabled={busy || !report.finished} onClick={() => void open(report)}>
            Open
          </Button>
        )}
        <Button kind="flat" aria-label={`${exporting}: ${name}`} disabled={busy || !report.finished} onClick={() => void save(report)}>
          {exporting}
        </Button>
        <Button kind="flat" className="settings-remove" disabled={busy} aria-label={`Delete: ${name}`} onClick={() => setDeleting(report.id)}>
          Delete
        </Button>
      </>
    );
  };

  const messages = (notice || problem || loadError) && (
    <Row stacked>
      <div aria-live="polite">{notice && <p>{notice}</p>}</div>
      {problem && <Wrong>{problem}</Wrong>}
      {loadError && (
        <>
          <Wrong>{loadError}</Wrong>
          <Button disabled={busy} onClick={() => void attempt(refresh)}>Try again</Button>
        </>
      )}
    </Row>
  );
  if (opened) {
    return (
      <>
        <div className="settings-actions">
          <Button
            disabled={busy}
            icon="chevron-left"
            onClick={() => {
              setOpened(null);
              setDeleting(null);
            }}
          >
            Back to reports
          </Button>
          {actions(opened.report)}
        </div>
        {messages}
        <Row stacked>
          <ReportFrame title={opened.report.title} html={opened.html} />
        </Row>
      </>
    );
  }
  const running = agent.enabled && agent.running;
  const listed = all ? reports : reports?.slice(0, FIRST);
  return (
    <>
      {reports?.length === 0 && <p className="settings-fold-about">No reports yet. One is written when an incident ends, or when you ask.</p>}
      {listed && listed.length > 0 && (
        <ul className="settings-reports" aria-label="Reports">
          {listed.map((report) => (
            <li key={report.id}>
              <div className="settings-row-about">
                <b>{report.title}</b>
                <span>
                  {moment(report.created)} · {level(report)}
                </span>
              </div>
              <div className="settings-report-actions">{actions(report)}</div>
            </li>
          ))}
        </ul>
      )}
      {reports && reports.length > FIRST && (
        <div className="settings-actions">
          <Button kind="flat" aria-expanded={all} onClick={() => setAll((now) => !now)}>
            {all ? "Show fewer" : `Show all ${reports.length}`}
          </Button>
        </div>
      )}
      {messages}
      <h5 className="settings-sub">Make one now</h5>
      <SelectRow id="report-target" label="Cameras to analyse" value={target} options={agent.report.targets.map((choice) => ({ value: choice, label: targetLabel(choice) }))} onChange={setTarget} />
      <FieldRow
        id="report-minutes"
        label="Last minutes"
        size="short"
        inputMode="numeric"
        value={minutes}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (running) void analyse();
        }}
        onChange={setMinutes}
      />
      <div className="settings-actions">
        <Button disabled={busy || !running} onClick={() => void analyse()}>
          Analyse recent events
        </Button>
        {!running && <span>Turn on the security agent and save first.</span>}
      </div>
    </>
  );
}
