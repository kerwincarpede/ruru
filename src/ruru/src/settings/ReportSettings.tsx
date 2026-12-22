import { useEffect, useState } from "react";
import { securityReport, securityReports, testSecurityMail, trySecurityReport, type AiProvider, type MailSecurity, type ReportItem, type SecurityAgent } from "../app/api";
import { PROVIDERS, aiInput, aiReady, type AiDraft } from "./aiDraft";
import { MAIL_PORTS, mailInput, mailPasswordKept, type MailDraft, type ReportDraft } from "./reportDraft";
import { AiFields, Editor } from "./SecurityAi";
import { ReportFrame } from "./SecurityReports";
import { message, when } from "./securityText";
import { useAsked } from "./useAsked";

interface ReportSettingsProps {
  saved: SecurityAgent;
  /** The live AI and texts on the page, which reports use too. */
  live: AiDraft;
  draft: ReportDraft;
  onChange: (draft: ReportDraft) => void;
  /** The last **Test** of the mail server. */
  mailTest: Test;
  onMailTest: (test: Test) => void;
  /** The page is open in a browser. */
  remote?: boolean;
}

/** How reports are written, where they go and how long they stay. */
export default function ReportSettings({ saved, live, draft, onChange, mailTest, onMailTest, remote = false }: ReportSettingsProps) {
  const Section = remote ? "h2" : "h4";
  const settings = saved.report;
  const { ai } = draft;
  const change = (part: Partial<ReportDraft>) => onChange({ ...draft, ...part });
  const keySaved = settings.ownAi && settings.aiKeySaved && ai?.provider === settings.aiProvider;
  const choose = (provider: AiProvider | "same") => {
    if (provider === "same") return change({ ai: null });
    const known = settings.ownAi && provider === settings.aiProvider;
    change({ ai: { provider, model: known ? settings.aiModel : "", url: known ? settings.aiUrl : "", key: "" } });
  };
  const ready = ai ? aiReady(ai, keySaved) : aiReady(live, saved.aiKeySaved && live.provider === saved.aiProvider);

  return (
    <>
      <section className="settings-section" aria-labelledby="report-settings-title">
        <Section id="report-settings-title">Report settings</Section>
        <fieldset className="dynamic-priority">
          <legend className="field-label">Send reports to</legend>
          <label className="field-check">
            <input type="checkbox" checked={draft.gotify} onChange={(event) => change({ gotify: event.target.checked })} />
            <span>Gotify</span>
          </label>
          <label className="field-check">
            <input type="checkbox" checked={draft.homeAssistant} onChange={(event) => change({ homeAssistant: event.target.checked })} />
            <span>Home Assistant</span>
          </label>
          <label className="field-check">
            <input type="checkbox" checked={draft.email} onChange={(event) => change({ email: event.target.checked })} />
            <span>Email</span>
          </label>
        </fieldset>
        {draft.email && <MailFields mail={draft.mail} passwordSaved={settings.mailPasswordSaved} passwordKept={mailPasswordKept(draft.mail, settings)} onChange={(mail) => change({ mail })} test={mailTest} onTest={onMailTest} />}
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
            value={draft.keepDays}
            autoComplete="off"
            onChange={(event) => change({ keepDays: event.target.value })}
          />
          <span id="report-keep-hint" className="field-hint">
            From 1 to 365. Older incidents are deleted with their reports and pictures.
          </span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="report-ai">
            AI for reports
          </label>
          <select id="report-ai" aria-describedby="report-ai-hint" value={ai?.provider ?? "same"} onChange={(event) => choose(event.target.value as AiProvider | "same")}>
            <option value="same">Same as AI assessment</option>
            {PROVIDERS.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </select>
          <span id="report-ai-hint" className="field-hint">
            Without an AI, or when it fails, the report has the facts Ruru collected and says Not assessed.
          </span>
        </div>
        {ai && <AiFields id="report-ai" forReports choice={ai} draft={draft} keySaved={keySaved} onChange={(part) => change({ ai: { ...ai, ...part } })} remote={remote} />}
        <Editor
          id="report-instructions"
          label="Report instructions"
          hint="What a report should cover and how. What is normal at home is used too. Ruru always adds its own rules, and leaves out statements that cite no picture or event."
          value={draft.instructions}
          original={settings.defaultInstructions}
          onChange={(instructions) => change({ instructions })}
        />
      </section>
      <TryReport live={live} draft={draft} ready={ready} remote={remote} />
    </>
  );
}

/** How a **Test** on the page is going. */
export type Test = { kind: "idle" } | { kind: "testing" } | { kind: "ok" } | { kind: "failed"; message: string };

const SECURITY: { value: MailSecurity; name: string }[] = [
  { value: "tls", name: "TLS" },
  { value: "starttls", name: "STARTTLS" },
  { value: "none", name: "None" },
];

/** The mail server reports go through, with its **Test**. */
function MailFields({ mail, passwordSaved, passwordKept, onChange, test, onTest: setTest }: { mail: MailDraft; passwordSaved: boolean; passwordKept: boolean; onChange: (mail: MailDraft) => void; test: Test; onTest: (test: Test) => void }) {
  const change = (part: Partial<MailDraft>) => {
    onChange({ ...mail, ...part });
    setTest({ kind: "idle" });
  };
  const secure = (security: MailSecurity) => change({ security, port: mail.port === MAIL_PORTS[mail.security] ? MAIL_PORTS[security] : mail.port });
  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      await testSecurityMail(mailInput(mail));
      setTest({ kind: "ok" });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };
  const field = (id: string, label: string, name: "host" | "port" | "username" | "password" | "from" | "to", placeholder: string, className = "field-grow") => (
    <div className={`field ${className}`}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type={name === "password" ? "password" : "text"}
        inputMode={name === "port" ? "numeric" : undefined}
        value={mail[name]}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => change({ [name]: event.target.value })}
      />
    </div>
  );

  return (
    <div className="settings-section" role="group" aria-label="Mail server">
      <div className="field-row">
        {field("mail-host", "Mail server", "host", "smtp.example.com")}
        {field("mail-port", "Port", "port", "", "field-port")}
        <div className="field">
          <label className="field-label" htmlFor="mail-security">
            Encryption
          </label>
          <select id="mail-security" value={mail.security} onChange={(event) => secure(event.target.value as MailSecurity)}>
            {SECURITY.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field-row">
        {field("mail-username", "Mail username", "username", "")}
        {field("mail-password", "Mail password", "password", passwordKept ? "Saved" : "")}
      </div>
      <div className="field-row">
        {field("mail-from", "From", "from", "ruru@example.com")}
        {field("mail-to", "To", "to", "you@example.com")}
      </div>
      <span className="field-hint">
        {passwordSaved && !passwordKept && mail.username.trim() !== "" && "Enter the password again: Ruru never sends the saved one to another server or account. "}
        Each report is one HTML file with its pictures, attached to the email. Put commas between addresses. Ruru keeps the password in a file only your desktop account
        can read. Leave the username empty if the server needs none.
      </span>
      <div className="settings-test" aria-live="polite">
        <button
          type="button"
          aria-label="Test the mail server"
          onClick={() => void runTest()}
          disabled={!mail.host.trim() || !mail.from.trim() || !mail.to.trim() || test.kind === "testing"}
        >
          {test.kind === "testing" ? "Testing…" : "Test"}
        </button>
        {test.kind === "ok" && <p className="test-ok">Sent. Check your inbox.</p>}
        {test.kind === "failed" && (
          <p className="test-failed" role="alert">
            {test.message}
          </p>
        )}
      </div>
    </div>
  );
}

/** Has a saved report written again with what is on the page, beside the saved one. */
function TryReport({ live, draft, ready, remote }: { live: AiDraft; draft: ReportDraft; ready: boolean; remote: boolean }) {
  const [Section, Heading] = remote ? (["h2", "h3"] as const) : (["h4", "h5"] as const);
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
      // The list of reports above says what is wrong.
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const write = async () => {
    const after = await trySecurityReport(chosen, aiInput(live), draft.ai && aiInput(draft.ai), draft.instructions, live.normal);
    return { before: await securityReport(chosen), after };
  };

  return (
    <section className="settings-section" aria-labelledby="report-try-title">
      <Section id="report-try-title">Try reports on a past incident</Section>
      <span className="field-hint">
        Writes a saved report again with the AI and instructions above, before you save them. It sends nothing, changes nothing, and counts as one of the hour’s
        assessments.
      </span>
      {reports?.length === 0 && <p className="security-state">No finished reports yet.</p>}
      {reports !== null && reports.length > 0 && (
        <>
          <div className="field">
            <label className="field-label" htmlFor="report-past">
              Past incident
            </label>
            <select
              id="report-past"
              value={chosen}
              disabled={tried.kind === "asking"}
              onChange={(event) => {
                setChosen(event.target.value);
                clear();
              }}
            >
              {reports.map((report) => (
                <option key={report.id} value={report.id}>
                  {when(report.created)}: {report.title}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-test" aria-live="polite">
            <button type="button" aria-label="Try the report" onClick={() => void ask(write)} disabled={!ready || tried.kind === "asking"}>
              {tried.kind === "asking" ? "Writing…" : "Try"}
            </button>
            {!ready && <span className="field-hint">Choose an AI and its model first.</span>}
            {tried.kind === "failed" && (
              <p className="test-failed" role="alert">
                {tried.message}
              </p>
            )}
          </div>
          {tried.kind === "answered" && (
            <div className="ai-answers">
              <div>
                <Heading className="report-heading">Saved report</Heading>
                <ReportFrame title="Saved report" html={tried.answer.before} />
              </div>
              <div>
                <Heading className="report-heading">New report</Heading>
                <ReportFrame title="New report" html={tried.answer.after} />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
