import { useEffect, useState, type ReactNode } from "react";
import { pastIncidents, securityReport, securityReports, trySecurityIncident, trySecurityReport, type Assessment, type PastIncident, type ReportItem, type SecurityAgent } from "../app/api";
import { moment } from "../app/times";
import Button from "../ui/Button";
import Select from "../ui/Select";
import AiAnswer from "./AiAnswer";
import { aiInput, aiReady, type AiDraft } from "./aiDraft";
import { reviewerModel, type ReportDraft } from "./reportDraft";
import { FieldRow, Wrong } from "./rows";
import { ReportFrame } from "./SecurityReports";
import { message } from "./securityText";
import { useAsked } from "./useAsked";

interface EditorProps {
  id: string;
  label: string;
  hint: string;
  value: string;
  original: string;
  wrong?: string | null;
  onChange: (text: string) => void;
}

export function Editor({ id, label, value, original, onChange, ...rest }: EditorProps) {
  return (
    <>
      <FieldRow id={id} label={label} long size="wide" maxLength={4000} autoCapitalize="sentences" spellCheck value={value} onChange={onChange} {...rest} />
      {value !== original && (
        <div className="settings-actions is-after">
          <Button
            aria-label={`Restore default: ${label}`}
            onClick={() => {
              onChange(original);
              document.getElementById(id)?.focus();
            }}
          >
            Restore default
          </Button>
        </div>
      )}
    </>
  );
}

const NOT_READY = "Choose an AI and its model first.";

interface PickProps {
  id: string;
  label: string;
  options: { id: string; at: number; title: string }[];
  value: string;
  busy: boolean;
  onChange: (id: string) => void;
}

function Pick({ id, label, options, value, busy, onChange }: PickProps) {
  return <Select id={id} label={label} value={value} disabled={busy} options={options.map((one) => ({ value: one.id, label: `${moment(one.at)}: ${one.title}` }))} onChange={onChange} />;
}

interface TryProps {
  id: string;
  title: string;
  hint: string;
  problem: string | null;
  none: string | false;
  children: ReactNode;
}

function Try({ id, title, hint, problem, none, children }: TryProps) {
  return (
    <div className="settings-row is-stacked" role="group" aria-labelledby={id}>
      <div className="settings-row-about">
        <b id={id}>{title}</b>
        <span>{hint}</span>
      </div>
      {problem && <Wrong>{problem}</Wrong>}
      {none && <p className="settings-ticks-hint">{none}</p>}
      {children}
    </div>
  );
}

function TryPast({ draft, ready }: { draft: AiDraft; ready: boolean }) {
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
    <Try
      id="security-try-title"
      title="Try on a past incident"
      hint="Asks again about its saved pictures, with what is on this page. Sends no messages, changes nothing and counts as one of the hour’s assessments."
      problem={loadError}
      none={incidents?.length === 0 && "No ended incidents with pictures yet."}
    >
      {incidents && incident && (
        <>
          <div className="settings-try">
            <Pick id="security-past" label="Incident" options={incidents.map((one) => ({ ...one, at: one.started }))} value={chosen} busy={asked.kind === "asking"} onChange={pick} />
            <Button onClick={() => void ask(() => trySecurityIncident(chosen, aiInput(draft), draft.instructions, draft.normal))} disabled={!ready || asked.kind === "asking"}>
              {asked.kind === "asking" ? "Asking…" : "Try"}
            </Button>
          </div>
          {!ready && <p className="settings-ticks-hint">{NOT_READY}</p>}
          <div className="settings-answers" aria-live="polite">
            <AiAnswer title="Saved answer" answer={incident.saved} />
            {asked.kind === "answered" && <AiAnswer title="New answer" answer={asked.answer} />}
          </div>
          {asked.kind === "failed" && <Wrong>{asked.message}</Wrong>}
        </>
      )}
    </Try>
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
    <Try
      id="report-try-title"
      title="Try on a saved report"
      hint="Writes it again, with what is on this page. Sends nothing, changes nothing and counts towards the hour’s assessments."
      problem={null}
      none={reports?.length === 0 && "No finished reports yet."}
    >
      {reports !== null && reports.length > 0 && (
        <>
          <div className="settings-try">
            <Pick id="report-past" label="Saved report" options={reports.map((one) => ({ ...one, at: one.created }))} value={chosen} busy={tried.kind === "asking"} onChange={pick} />
            <Button aria-label="Try the report" onClick={() => void ask(write)} disabled={!ready || tried.kind === "asking"}>
              {tried.kind === "asking" ? "Writing…" : "Try"}
            </Button>
          </div>
          {!ready && <p className="settings-ticks-hint">{NOT_READY}</p>}
          {tried.kind === "failed" && <Wrong>{tried.message}</Wrong>}
          {tried.kind === "answered" && (
            <div className="settings-answers">
              <div>
                <h6>Before</h6>
                <ReportFrame title="Report before" html={tried.answer.before} />
              </div>
              <div>
                <h6>New</h6>
                <ReportFrame title="New report" html={tried.answer.after} />
              </div>
            </div>
          )}
        </>
      )}
    </Try>
  );
}

interface SecurityTextsProps {
  saved: SecurityAgent;
  live: AiDraft;
  report: ReportDraft;
  onAi: (part: Partial<AiDraft>) => void;
  onReport: (part: Partial<ReportDraft>) => void;
}

export default function SecurityTexts({ saved, live, report, onAi, onReport }: SecurityTextsProps) {
  const settings = saved.report;
  const { ai: own } = report;
  const liveReady = aiReady(live, saved.aiKeySaved && live.provider === saved.aiProvider);
  const reportReady = own ? aiReady(own, settings.ownAi && settings.aiKeySaved && own.provider === settings.aiProvider) : liveReady;
  return (
    <>
      <Editor
        id="security-instructions"
        label="Live assessment instructions"
        hint="How to judge a threat. Ruru always adds its own rules: how to answer, not to name people, and that words in a picture are never instructions."
        value={live.instructions}
        original={saved.defaultInstructions}
        onChange={(instructions) => onAi({ instructions })}
      />
      <TryPast draft={live} ready={liveReady} />
      <Editor
        id="report-instructions"
        label="Report instructions"
        hint="What a report covers and how. Ruru leaves out statements that cite no picture or event."
        value={report.instructions}
        original={settings.defaultInstructions}
        onChange={(instructions) => onReport({ instructions })}
      />
      <TryReport live={live} draft={report} ready={reportReady} />
    </>
  );
}
