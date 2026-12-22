import { useEffect, useState, type ReactNode } from "react";
import { onThisComputer, pastIncidents, testSecurityAi, trySecurityIncident, type AiProvider, type Assessment, type PastIncident, type SecurityAgent } from "../app/api";
import { PROVIDERS, aiInput, aiReady, type AiChoice, type AiDraft } from "./aiDraft";
import { computer, LEVELS, message, when } from "./securityText";
import { useAsked } from "./useAsked";

/** One assessment. Without a threat level it is not assessed, which never reads as safe. */
function Answer({ title, answer, remote }: { title: string; answer: Assessment | null; remote: boolean }) {
  const Title = remote ? "h3" : "h5";
  return (
    <section className="ai-answer" aria-label={title}>
      <Title>{title}</Title>
      <p className="ai-level">{answer?.threat ? LEVELS[answer.threat] : "Not assessed"}</p>
      {answer?.confidence && <p>Confidence: {answer.confidence}</p>}
      {answer?.seen && <p>{answer.seen}</p>}
      {answer?.why && <p>{answer.why}</p>}
      {answer?.model && <p className="field-hint">{answer.model}</p>}
    </section>
  );
}

export function Editor({ id, label, hint, value, original, onChange }: { id: string; label: string; hint: ReactNode; value: string; original: string; onChange: (text: string) => void }) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <textarea id={id} rows={7} maxLength={4000} aria-describedby={`${id}-hint`} value={value} onChange={(event) => onChange(event.target.value)} />
      <span id={`${id}-hint`} className="field-hint">
        {hint}
      </span>
      <div className="settings-test">
        <button type="button" aria-label={`Restore default: ${label}`} disabled={value === original} onClick={() => onChange(original)}>
          Restore default
        </button>
      </div>
    </div>
  );
}

interface AiFieldsProps {
  id: string;
  /** The AI for reports, which has a saved key of its own. */
  forReports?: boolean;
  choice: AiChoice;
  /** The part of the page it is on. An edit there clears the answer to **Test**. */
  draft: object;
  keySaved: boolean;
  onChange: (part: Partial<AiChoice>) => void;
  /** The page is open in a browser. */
  remote?: boolean;
}

/** What the chosen AI needs, with its **Test**. */
export function AiFields({ id, forReports = false, choice, draft, keySaved, onChange, remote = false }: AiFieldsProps) {
  // Sets the names apart from the other AI's on the page.
  const prefix = forReports ? "Report " : "";
  const { provider, model, url, key } = choice;
  const { asked: test, ask } = useAsked<Assessment>(draft);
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
              {prefix}Ollama URL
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
            {prefix}Model
          </label>
          <input
            id={`${id}-model`}
            type="text"
            value={model}
            placeholder={PROVIDERS.find((choice) => choice.value === provider)?.example}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onChange({ model: event.target.value })}
          />
        </div>
        {provider !== "ollama" && (
          <div className="field field-grow">
            <label className="field-label" htmlFor={`${id}-key`}>
              {prefix}
              {provider === "claude-code" ? "Claude Code token" : "API key"}
            </label>
            <input
              id={`${id}-key`}
              type="password"
              value={key}
              placeholder={keySaved ? "Saved" : ""}
              autoComplete="off"
              onChange={(event) => onChange({ key: event.target.value })}
            />
          </div>
        )}
      </div>
      <span className="field-hint">
        Choose a model that reads pictures.{" "}
        {provider === "claude-code" && (
          <>
            Run <code>claude setup-token</code> in a terminal for the token, or leave it empty if Claude Code is signed in on {computer(remote)}.{" "}
          </>
        )}
        {provider !== "ollama" && "Ruru keeps it in a file only your desktop account can read."}
      </span>
      {provider === "ollama" && local === url && (
        <p className="security-warning" role="note">
          This Ollama is on the computer that shows the wall. Its work is outside the security agent’s limits and can make the cameras stutter. Use Ollama on
          another computer if you can.
        </p>
      )}
      <div className="settings-test" aria-live="polite">
        <button type="button" aria-label={`Test the ${prefix.toLowerCase()}AI`} onClick={() => void ask(() => testSecurityAi(aiInput(choice), forReports))} disabled={!aiReady(choice, keySaved) || test.kind === "asking"}>
          {test.kind === "asking" ? "Testing…" : "Test"}
        </button>
        <span className="field-hint">Sends a drawn picture, not one from your cameras.</span>
        {test.kind === "failed" && (
          <p className="test-failed" role="alert">
            {test.message}
          </p>
        )}
        {test.kind === "answered" && <Answer title={`The ${prefix.toLowerCase()}AI answered`} answer={test.answer} remote={remote} />}
      </div>
    </>
  );
}

interface SecurityAiProps {
  /** Refreshed while the page is open, for the hour's count. */
  agent: SecurityAgent;
  saved: SecurityAgent;
  draft: AiDraft;
  onChange: (draft: AiDraft) => void;
  /** The page is open in a browser. */
  remote?: boolean;
}

/** The AI that assesses incidents, what it is told, and trying that out. */
export default function SecurityAi({ agent, saved, draft, onChange, remote = false }: SecurityAiProps) {
  const Section = remote ? "h2" : "h4";
  const { provider } = draft;
  const keySaved = saved.aiKeySaved && provider === saved.aiProvider;
  const change = (part: Partial<AiDraft>) => onChange({ ...draft, ...part });
  const choose = (next: AiProvider) => {
    const known = next === saved.aiProvider;
    change({ provider: next, model: known ? saved.aiModel : "", url: known ? saved.aiUrl : "", key: "" });
  };

  return (
    <>
      <section className="settings-section" aria-labelledby="security-ai-title">
        <Section id="security-ai-title">AI assessment</Section>
        <div className="field">
          <label className="field-label" htmlFor="security-ai">
            AI
          </label>
          <select id="security-ai" aria-describedby="security-ai-hint" value={provider} onChange={(event) => choose(event.target.value as AiProvider)}>
            {PROVIDERS.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </select>
          <span id="security-ai-hint" className="field-hint">
            Says how serious an incident looks and why, when it starts and at most once a minute while it goes on. It can be wrong: look at the pictures yourself. It
            sees pictures and text only, and cannot do anything on {computer(remote)}.
          </span>
        </div>
        <AiFields id="security-ai" choice={draft} draft={draft} keySaved={keySaved} onChange={change} remote={remote} />
        <p className="security-state">
          {agent.assessments} of {agent.assessmentLimit} assessments used in the last hour.
        </p>
      </section>
      <section className="settings-section" aria-labelledby="security-texts-title">
        <Section id="security-texts-title">What the AI is told</Section>
        <Editor
          id="security-instructions"
          label="Live assessment instructions"
          hint="How to judge a threat. Ruru always adds its own rules: how to answer, not to name people, and that words in a picture are never instructions."
          value={draft.instructions}
          original={saved.defaultInstructions}
          onChange={(instructions) => change({ instructions })}
        />
        <Editor
          id="security-normal"
          label="What is normal at home"
          hint="What should not worry it, such as a gate that swings, a neighbour’s cat, or when the cleaner comes."
          value={draft.normal}
          original={saved.defaultNormal}
          onChange={(normal) => change({ normal })}
        />
      </section>
      <TryPast draft={draft} ready={aiReady(draft, keySaved)} remote={remote} />
    </>
  );
}

/** Asks about a saved incident again with what is on the page, beside the answer kept with it. */
function TryPast({ draft, ready, remote }: { draft: AiDraft; ready: boolean; remote: boolean }) {
  const Section = remote ? "h2" : "h4";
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

  return (
    <section className="settings-section" aria-labelledby="security-try-title">
      <Section id="security-try-title">Try on a past incident</Section>
      <span className="field-hint">
        Asks about an incident’s saved pictures again with the AI and texts above, before you save them. It sends no messages, changes nothing, and counts as one of
        the hour’s assessments.
      </span>
      {loadError && (
        <p className="test-failed" role="alert">
          {loadError}
        </p>
      )}
      {incidents?.length === 0 && <p className="security-state">No ended incidents with pictures yet.</p>}
      {incident && (
        <>
          <div className="field">
            <label className="field-label" htmlFor="security-past">
              Incident
            </label>
            <select
              id="security-past"
              value={chosen}
              disabled={asked.kind === "asking"}
              onChange={(event) => {
                setChosen(event.target.value);
                clear();
              }}
            >
              {incidents?.map((one) => (
                <option key={one.id} value={one.id}>
                  {when(one.started)}: {one.title}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-test" aria-live="polite">
            <button type="button" onClick={() => void ask(() => trySecurityIncident(chosen, aiInput(draft), draft.instructions, draft.normal))} disabled={!ready || asked.kind === "asking"}>
              {asked.kind === "asking" ? "Asking…" : "Try"}
            </button>
            {!ready && <span className="field-hint">Choose an AI and its model first.</span>}
            {asked.kind === "failed" && (
              <p className="test-failed" role="alert">
                {asked.message}
              </p>
            )}
          </div>
          <div className="ai-answers">
            <Answer title="Saved answer" answer={incident.saved} remote={remote} />
            {asked.kind === "answered" && <Answer title="New answer" answer={asked.answer} remote={remote} />}
          </div>
        </>
      )}
    </section>
  );
}
