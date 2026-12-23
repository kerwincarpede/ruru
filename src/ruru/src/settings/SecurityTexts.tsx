import { useEffect, useState } from "react";
import { pastIncidents, securityReport, securityReports, trySecurityIncident, trySecurityReport, type Assessment, type PastIncident, type ReportItem, type SecurityAgent } from "../app/api";
import { moment } from "../app/times";
import AiAnswer from "./AiAnswer";
import { aiInput, aiReady, type AiDraft } from "./aiDraft";
import { reviewerModel, type ReportDraft } from "./reportDraft";
import { ReportFrame } from "./SecurityReports";
import { message } from "./securityText";
import { useAsked } from "./useAsked";

function Editor({ id, label, hint, value, original, onChange }: { id: string; label: string; hint: string; value: string; original: string; onChange: (text: string) => void }) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <span id={`${id}-hint`} className="field-hint">
        {hint}
      </span>
      <textarea id={id} rows={5} maxLength={4000} aria-describedby={`${id}-hint`} value={value} onChange={(event) => onChange(event.target.value)} />
      {value !== original && (
        <div className="settings-test">
          <button
            type="button"
            aria-label={`Restore default: ${label}`}
            onClick={() => {
              onChange(original);
              document.getElementById(id)?.focus();
            }}
          >
            Restore default
          </button>
        </div>
      )}
    </div>
  );
}

const NOT_READY = "Choose an AI and its model first, in The AI.";

interface PickProps {
  id: string;
  label: string;
  options: { id: string; at: number; title: string }[];
  value: string;
  busy: boolean;
  onChange: (id: string) => void;
}

function Pick({ id, label, options, value, busy, onChange }: PickProps) {
  return (
    <div className="field field-grow">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} value={value} disabled={busy} onChange={(event) => onChange(event.target.value)}>
        {options.map((one) => (
          <option key={one.id} value={one.id}>
            {moment(one.at)}: {one.title}
          </option>
        ))}
      </select>
    </div>
  );
}

function TryPast({ draft, ready, remote }: { draft: AiDraft; ready: boolean; remote: boolean }) {
  const [incidents, setIncidents] = useState<PastIncident[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  const { asked, ask, clear } = useAsked<Assessment>(draft);

  useEffect(() => {
    let active = true;
    pastIncidents()
      .then((found) => {
        if (!active) return;
        setIncidents(found);
        setChosen(found[0]?.id ?? "");
      })
      .catch((error: unknown) => active && setLoadError(message(error)));
    return () => {
      active = false;
    };
  }, []);

  const incident = incidents?.find((one) => one.id === chosen);
  const pick = (id: string) => {
    setChosen(id);
    clear();
  };

  return (
    <div className="try-box" role="group" aria-labelledby="security-try-title">
      <p id="security-try-title" className="field-label">
        Try on a past incident
      </p>
      <p className="field-hint">Asks again about its saved pictures, with what is on this page. Sends no messages, changes nothing and counts as one of the hour’s assessments.</p>
      {loadError && (
        <p className="test-failed" role="alert">
          {loadError}
        </p>
      )}
      {incidents?.length === 0 && <p className="security-state">No ended incidents with pictures yet.</p>}
      {incidents && incident && (
        <>
          <div className="field-row try-row">
            <Pick id="security-past" label="Incident" options={incidents.map((one) => ({ ...one, at: one.started }))} value={chosen} busy={asked.kind === "asking"} onChange={pick} />
            <div className="settings-test">
              <button type="button" onClick={() => void ask(() => trySecurityIncident(chosen, aiInput(draft), draft.instructions, draft.normal))} disabled={!ready || asked.kind === "asking"}>
                {asked.kind === "asking" ? "Asking…" : "Try"}
              </button>
            </div>
          </div>
          {!ready && <p className="field-hint">{NOT_READY}</p>}
          <div className="ai-answers" aria-live="polite">
            <AiAnswer title="Saved answer" answer={incident.saved} remote={remote} />
            {asked.kind === "answered" && <AiAnswer title="New answer" answer={asked.answer} remote={remote} />}
          </div>
          {asked.kind === "failed" && (
            <p className="test-failed" role="alert">
              {asked.message}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function TryReport({ live, draft, ready }: { live: AiDraft; draft: ReportDraft; ready: boolean }) {
  const [reports, setReports] = useState<ReportItem[] | null>(null);
  const [chosen, setChosen] = useState("");
  const { asked: tried, ask, clear } = useAsked<{ before: string; after: string }>(live, draft);

  useEffect(() => {
    let active = true;
    securityReports()
      .then((found) => {
        if (!active) return;
        const finished = found.filter((report) => report.finished);
        setReports(finished);
        setChosen(finished[0]?.id ?? "");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const write = async () => {
    const after = await trySecurityReport(chosen, aiInput(live), draft.ai && aiInput(draft.ai), reviewerModel(draft), draft.instructions, live.normal);
    return { before: await securityReport(chosen), after };
  };
  const pick = (id: string) => {
    setChosen(id);
    clear();
  };

  return (
    <div className="try-box" role="group" aria-labelledby="report-try-title">
      <p id="report-try-title" className="field-label">
        Try on a saved report
      </p>
      <p className="field-hint">Writes it again, with what is on this page. Sends nothing, changes nothing and counts towards the hour’s assessments.</p>
      {reports?.length === 0 && <p className="security-state">No finished reports yet.</p>}
      {reports !== null && reports.length > 0 && (
        <>
          <div className="field-row try-row">
            <Pick id="report-past" label="Saved report" options={reports.map((one) => ({ ...one, at: one.created }))} value={chosen} busy={tried.kind === "asking"} onChange={pick} />
            <div className="settings-test">
              <button type="button" aria-label="Try the report" onClick={() => void ask(write)} disabled={!ready || tried.kind === "asking"}>
                {tried.kind === "asking" ? "Writing…" : "Try"}
              </button>
            </div>
          </div>
          {!ready && <p className="field-hint">{NOT_READY}</p>}
          {tried.kind === "failed" && (
            <p className="test-failed" role="alert">
              {tried.message}
            </p>
          )}
          {tried.kind === "answered" && (
            <div className="ai-answers">
              <div>
                <p className="report-heading">Before</p>
                <ReportFrame title="Report before" html={tried.answer.before} />
              </div>
              <div>
                <p className="report-heading">New</p>
                <ReportFrame title="New report" html={tried.answer.after} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface SecurityTextsProps {
  saved: SecurityAgent;
  live: AiDraft;
  report: ReportDraft;
  onAi: (part: Partial<AiDraft>) => void;
  onReport: (part: Partial<ReportDraft>) => void;
  remote?: boolean;
}

export default function SecurityTexts({ saved, live, report, onAi, onReport, remote = false }: SecurityTextsProps) {
  const Sub = remote ? "h3" : "h5";
  const settings = saved.report;
  const { ai: own } = report;
  const liveReady = aiReady(live, saved.aiKeySaved && live.provider === saved.aiProvider);
  const reportReady = own ? aiReady(own, settings.ownAi && settings.aiKeySaved && own.provider === settings.aiProvider) : liveReady;
  return (
    <>
      <Editor
        id="security-normal"
        label="What is normal at home"
        hint="What should not worry it, such as a gate that swings, a neighbour’s cat, or when the cleaner comes."
        value={live.normal}
        original={saved.defaultNormal}
        onChange={(normal) => onAi({ normal })}
      />
      <div className="settings-part">
        <Sub>How it judges</Sub>
        <Editor
          id="security-instructions"
          label="Live assessment instructions"
          hint="How to judge a threat. Ruru always adds its own rules: how to answer, not to name people, and that words in a picture are never instructions."
          value={live.instructions}
          original={saved.defaultInstructions}
          onChange={(instructions) => onAi({ instructions })}
        />
        <TryPast draft={live} ready={liveReady} remote={remote} />
      </div>
      <div className="settings-part">
        <Sub>How it writes</Sub>
        <Editor
          id="report-instructions"
          label="Report instructions"
          hint="What a report covers and how. Ruru leaves out statements that cite no picture or event."
          value={report.instructions}
          original={settings.defaultInstructions}
          onChange={(instructions) => onReport({ instructions })}
        />
        <TryReport live={live} draft={report} ready={reportReady} />
      </div>
    </>
  );
}
