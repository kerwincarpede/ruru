import { useEffect, useState, type ReactNode } from "react";
import { onThisComputer, testSecurityAi, type AiProvider, type SecurityAgent, type Assessment } from "../app/api";
import AiAnswer from "./AiAnswer";
import { PROVIDERS, aiInput, aiReady, type AiChoice, type AiDraft } from "./aiDraft";
import type { ReportDraft } from "./reportDraft";
import { reportProvider, type SecurityDraft } from "./securityDraft";
import { computer } from "./securityText";
import { useAsked } from "./useAsked";

interface AiTestProps {
  name: string;
  choice: AiChoice;
  draft: object;
  ready: boolean;
  ownKey: boolean;
  remote: boolean;
}

function AiTest({ name, choice, draft, ready, ownKey, remote }: AiTestProps) {
  const { asked: test, ask } = useAsked<Assessment>(draft);
  return (
    <div className="settings-test" aria-live="polite">
      <button type="button" aria-label={`Test the ${name}`} onClick={() => void ask(() => testSecurityAi(aiInput(choice), ownKey))} disabled={!ready || test.kind === "asking"}>
        {test.kind === "asking" ? "Testing…" : "Test"}
      </button>
      <span className="field-hint">Sends a drawn picture, not one from your cameras.</span>
      {test.kind === "failed" && (
        <p className="test-failed" role="alert">
          {test.message}
        </p>
      )}
      {test.kind === "answered" && <AiAnswer title={`The ${name} answered`} answer={test.answer} remote={remote} />}
    </div>
  );
}

interface AiFieldsProps {
  id: string;
  forReports?: boolean;
  choice: AiChoice;
  draft: object;
  keySaved: boolean;
  onChange: (part: Partial<AiChoice>) => void;
  remote: boolean;
}

function AiFields({ id, forReports = false, choice, draft, keySaved, onChange, remote }: AiFieldsProps) {
  const label = (text: string) => (forReports ? `Report ${/^(API|Claude|Ollama)/.test(text) ? text : text.toLowerCase()}` : text);
  const { provider, model, url, key } = choice;
  const [local, setLocal] = useState<string | null>(null);

  useEffect(() => {
    if (provider !== "ollama" || !url.trim()) return;
    let active = true;
    const wait = window.setTimeout(() => {
      onThisComputer(url)
        .then((here) => active && setLocal(here ? url : null))
        .catch(() => active && setLocal(null));
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(wait);
    };
  }, [provider, url]);

  if (provider === "none") return null;
  return (
    <>
      <div className="field-row">
        {provider === "ollama" && (
          <div className="field field-grow">
            <label className="field-label" htmlFor={`${id}-url`}>
              {label("Ollama URL")}
            </label>
            <input
              id={`${id}-url`}
              type="text"
              inputMode="url"
              value={url}
              placeholder="http://192.168.1.20:11434"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ url: event.target.value })}
            />
          </div>
        )}
        <div className="field field-grow">
          <label className="field-label" htmlFor={`${id}-model`}>
            {label("Model")}
          </label>
          <input
            id={`${id}-model`}
            type="text"
            aria-describedby={`${id}-model-hint`}
            value={model}
            placeholder={PROVIDERS.find((choice) => choice.value === provider)?.example}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onChange({ model: event.target.value })}
          />
          <span id={`${id}-model-hint`} className="field-hint">
            One that reads pictures.
          </span>
        </div>
        {provider !== "ollama" && (
          <div className="field field-grow">
            <label className="field-label" htmlFor={`${id}-key`}>
              {label(provider === "claude-code" ? "Claude Code token" : "API key")}
            </label>
            <input
              id={`${id}-key`}
              type="password"
              aria-describedby={`${id}-key-hint`}
              value={key}
              placeholder={keySaved ? "Saved" : ""}
              autoComplete="off"
              onChange={(event) => onChange({ key: event.target.value })}
            />
            <span id={`${id}-key-hint`} className="field-hint">
              {provider === "claude-code" && (
                <>
                  From <code>claude setup-token</code>. Leave it empty if Claude Code is signed in on {computer(remote)}.{" "}
                </>
              )}
              Kept in a file only your desktop account can read.
            </span>
          </div>
        )}
      </div>
      {provider === "ollama" && local === url && (
        <p className="security-warning" role="note">
          This Ollama is on the computer that shows the wall, and can make the cameras stutter. Use one on another computer if you can.
        </p>
      )}
      <AiTest name={forReports ? "report AI" : "AI"} choice={choice} draft={draft} ready={aiReady(choice, keySaved)} ownKey={forReports} remote={remote} />
    </>
  );
}

function Step({ title, about, children, remote }: { title: string; about: ReactNode; children: ReactNode; remote: boolean }) {
  const Title = remote ? "h3" : "h5";
  return (
    <li className="ai-step">
      <Title>{title}</Title>
      <p className="field-hint">{about}</p>
      {children}
    </li>
  );
}

interface SecurityAiProps {
  agent: SecurityAgent;
  saved: SecurityAgent;
  draft: SecurityDraft;
  invalid: string | undefined;
  onAi: (part: Partial<AiDraft>) => void;
  onReport: (part: Partial<ReportDraft>) => void;
  remote?: boolean;
}

export default function SecurityAi({ agent, saved, draft, invalid, onAi, onReport, remote = false }: SecurityAiProps) {
  const { ai, report } = draft;
  const { ai: own, review, reviewer } = report;
  const settings = saved.report;
  const keySaved = saved.aiKeySaved && ai.provider === saved.aiProvider;
  const ownKeySaved = settings.ownAi && settings.aiKeySaved && own?.provider === settings.aiProvider;
  const writer = reportProvider(draft);
  const checker: AiChoice = { ...(own ?? ai), model: reviewer };

  const choose = (provider: AiProvider) => {
    const known = provider === saved.aiProvider;
    onAi({ provider, model: known ? saved.aiModel : "", url: known ? saved.aiUrl : "", key: "" });
  };
  const chooseOwn = (provider: AiProvider | "same") => {
    if (provider === "same") return onReport({ ai: null });
    const known = settings.ownAi && provider === settings.aiProvider;
    onReport({ ai: { provider, model: known ? settings.aiModel : "", url: known ? settings.aiUrl : "", key: "" } });
  };
  const providers = PROVIDERS.map((choice) => (
    <option key={choice.value} value={choice.value}>
      {choice.name}
    </option>
  ));

  return (
    <>
      <ol className="ai-steps">
        <Step title="Looks while it happens" about="Says how serious an incident is when it starts, then at most once a minute." remote={remote}>
          <div className="field">
            <label className="field-label" htmlFor="security-ai">
              AI
            </label>
            <select id="security-ai" value={ai.provider} onChange={(event) => choose(event.target.value as AiProvider)}>
              {providers}
            </select>
          </div>
          <AiFields id="security-ai" choice={ai} draft={ai} keySaved={keySaved} onChange={onAi} remote={remote} />
        </Step>
        <Step title="Writes the report" about="Says what happened once it is over. Without an AI, a report has only the facts Ruru collected." remote={remote}>
          <div className="field">
            <label className="field-label" htmlFor="report-ai">
              AI for reports
            </label>
            <select id="report-ai" value={own?.provider ?? "same"} onChange={(event) => chooseOwn(event.target.value as AiProvider | "same")}>
              <option value="same">Same as above</option>
              {providers}
            </select>
          </div>
          {own && <AiFields id="report-ai" forReports choice={own} draft={report} keySaved={ownKeySaved} onChange={(part) => onReport({ ai: { ...own, ...part } })} remote={remote} />}
        </Step>
        <Step title="Checks the report" about="A second, stronger AI fixes what is wrong and draws what happened." remote={remote}>
          <div className="field-check">
            <input
              id="reviewer"
              type="checkbox"
              aria-describedby="reviewer-hint"
              checked={review && writer !== "none"}
              disabled={writer === "none"}
              onChange={(event) => onReport({ review: event.target.checked, reviewer: reviewer || (writer === "claude-code" ? settings.defaultReviewer : "") })}
            />
            <label className="field-label" htmlFor="reviewer">
              Have a second AI check each report
            </label>
            <span id="reviewer-hint" className="field-hint">
              {writer === "none" ? "Choose an AI for reports first." : "One more question for each report, sent to the same AI provider. If it fails, the first report is kept."}
            </span>
          </div>
          {review && writer !== "none" && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="reviewer-model">
                  Reviewer model
                </label>
                <input
                  id="reviewer-model"
                  type="text"
                  aria-describedby="reviewer-model-hint"
                  aria-invalid={invalid === "reviewer-model" || undefined}
                  value={reviewer}
                  placeholder={writer === "claude-code" ? settings.defaultReviewer : PROVIDERS.find(({ value }) => value === writer)?.example}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => onReport({ reviewer: event.target.value })}
                />
                <span id="reviewer-model-hint" className="field-hint">
                  Best a stronger one than writes the report. It uses the same address and key.
                </span>
              </div>
              <AiTest name="second AI" choice={checker} draft={draft} ready={aiReady(checker, own ? ownKeySaved : keySaved)} ownKey={own !== null} remote={remote} />
            </>
          )}
        </Step>
      </ol>
      <p className="security-state">
        {agent.assessments} of {agent.assessmentLimit} assessments used in the last hour.
      </p>
      <p className="field-hint">An AI can be wrong, so look at the pictures yourself. It gets pictures and text only, and cannot do anything on {computer(remote)}.</p>
    </>
  );
}
