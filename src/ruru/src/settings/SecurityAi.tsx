import { useEffect, useState, type ReactNode } from "react";
import { onThisComputer, pastIncidents, testSecurityAi, trySecurityIncident, type AiProvider, type Assessment, type PastIncident, type SecurityAgent } from "../app/api";
import { aiInput, type AiDraft } from "./aiDraft";

const PROVIDERS: { value: AiProvider; name: string; example: string }[] = [
  { value: "none", name: "None", example: "" },
  { value: "ollama", name: "Ollama", example: "qwen3-vl" },
  { value: "openrouter", name: "OpenRouter", example: "company/model" },
  { value: "openai", name: "OpenAI", example: "gpt-…" },
  { value: "claude-code", name: "Claude Code", example: "sonnet" },
];

const LEVELS = { none: "No threat", low: "Low threat", medium: "Medium threat", high: "High threat" };

type Asked = { kind: "idle" } | { kind: "asking" } | { kind: "answered"; answer: Assessment } | { kind: "failed"; message: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A question to the AI about the page as it is. An edit clears the answer, and one that arrives
 * after the edit is dropped, so an answer never sits beside texts it was not made with.
 */
function useAsked(draft: AiDraft) {
  const [last, setLast] = useState<{ draft: AiDraft; asked: Asked }>({ draft, asked: { kind: "idle" } });
  const finish = (asked: Asked) => setLast((now) => (now.draft === draft ? { draft, asked } : now));
  const ask = async (question: () => Promise<Assessment>) => {
    setLast({ draft, asked: { kind: "asking" } });
    try {
      finish({ kind: "answered", answer: await question() });
    } catch (error) {
      finish({ kind: "failed", message: message(error) });
    }
  };
  const asked: Asked = last.draft === draft ? last.asked : { kind: "idle" };
  return { asked, ask, clear: () => setLast({ draft, asked: { kind: "idle" } }) };
}

/** One assessment. Without a threat level it is not assessed, which never reads as safe. */
function Answer({ title, answer }: { title: string; answer: Assessment | null }) {
  return (
    <section className="ai-answer" aria-label={title}>
      <h5>{title}</h5>
      <p className="ai-level">{answer?.threat ? LEVELS[answer.threat] : "Not assessed"}</p>
      {answer?.confidence && <p>Confidence: {answer.confidence}</p>}
      {answer?.seen && <p>{answer.seen}</p>}
      {answer?.why && <p>{answer.why}</p>}
      {answer?.model && <p className="field-hint">{answer.model}</p>}
    </section>
  );
}

function Editor({ id, label, hint, value, original, onChange }: { id: string; label: string; hint: ReactNode; value: string; original: string; onChange: (text: string) => void }) {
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

interface SecurityAiProps {
  /** Refreshed while the page is open, for the hour's count. */
  agent: SecurityAgent;
  saved: SecurityAgent;
  draft: AiDraft;
  onChange: (draft: AiDraft) => void;
}

/** The AI that assesses incidents, what it is told, and trying that out. */
export default function SecurityAi({ agent, saved, draft, onChange }: SecurityAiProps) {
  const { provider, model, url, key } = draft;
  const { asked: test, ask } = useAsked(draft);
  const [local, setLocal] = useState<string | null>(null);
  const keySaved = saved.aiKeySaved && provider === saved.aiProvider;
  const needsKey = provider === "openrouter" || provider === "openai";
  const ready = provider !== "none" && model.trim() !== "" && (provider !== "ollama" || url.trim() !== "") && (!needsKey || key !== "" || keySaved);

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

  const change = (part: Partial<AiDraft>) => onChange({ ...draft, ...part });
  const choose = (next: AiProvider) => {
    const known = next === saved.aiProvider;
    change({ provider: next, model: known ? saved.aiModel : "", url: known ? saved.aiUrl : "", key: "" });
  };

  return (
    <>
      <section className="settings-section" aria-labelledby="security-ai-title">
        <h4 id="security-ai-title">AI assessment</h4>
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
            sees pictures and text only, and cannot do anything on this computer.
          </span>
        </div>
        {provider !== "none" && (
          <>
            <div className="field-row">
              {provider === "ollama" && (
                <div className="field field-grow">
                  <label className="field-label" htmlFor="security-ai-url">
                    Ollama URL
                  </label>
                  <input
                    id="security-ai-url"
                    type="text"
                    inputMode="url"
                    value={url}
                    placeholder="http://192.168.1.20:11434"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => change({ url: event.target.value })}
                  />
                </div>
              )}
              <div className="field field-grow">
                <label className="field-label" htmlFor="security-ai-model">
                  Model
                </label>
                <input
                  id="security-ai-model"
                  type="text"
                  value={model}
                  placeholder={PROVIDERS.find((choice) => choice.value === provider)?.example}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => change({ model: event.target.value })}
                />
              </div>
              {provider !== "ollama" && (
                <div className="field field-grow">
                  <label className="field-label" htmlFor="security-ai-key">
                    {provider === "claude-code" ? "Claude Code token" : "API key"}
                  </label>
                  <input
                    id="security-ai-key"
                    type="password"
                    value={key}
                    placeholder={keySaved ? "Saved" : ""}
                    autoComplete="off"
                    onChange={(event) => change({ key: event.target.value })}
                  />
                </div>
              )}
            </div>
            <span className="field-hint">
              Choose a model that reads pictures.{" "}
              {provider === "claude-code" && (
                <>
                  Run <code>claude setup-token</code> in a terminal for the token, or leave it empty if Claude Code is signed in on this computer.{" "}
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
              <button type="button" aria-label="Test the AI" onClick={() => void ask(() => testSecurityAi(aiInput(draft)))} disabled={!ready || test.kind === "asking"}>
                {test.kind === "asking" ? "Testing…" : "Test"}
              </button>
              <span className="field-hint">Sends a drawn picture, not one from your cameras.</span>
              {test.kind === "failed" && (
                <p className="test-failed" role="alert">
                  {test.message}
                </p>
              )}
              {test.kind === "answered" && <Answer title="The AI answered" answer={test.answer} />}
            </div>
          </>
        )}
        <p className="security-state">
          {agent.assessments} of {agent.assessmentLimit} assessments used in the last hour.
        </p>
      </section>
      <section className="settings-section" aria-labelledby="security-texts-title">
        <h4 id="security-texts-title">What the AI is told</h4>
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
      <TryPast draft={draft} ready={ready} />
    </>
  );
}

function when(started: number): string {
  return new Date(started * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Asks about a saved incident again with what is on the page, beside the answer kept with it. */
function TryPast({ draft, ready }: { draft: AiDraft; ready: boolean }) {
  const [incidents, setIncidents] = useState<PastIncident[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  const { asked, ask, clear } = useAsked(draft);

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
      <h4 id="security-try-title">Try on a past incident</h4>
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
            <Answer title="Saved answer" answer={incident.saved} />
            {asked.kind === "answered" && <Answer title="New answer" answer={asked.answer} />}
          </div>
        </>
      )}
    </section>
  );
}
