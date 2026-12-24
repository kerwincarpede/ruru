import { useEffect, useState } from "react";
import { onThisComputer, testSecurityAi, type AiProvider, type SecurityAgent, type Assessment } from "../app/api";
import AiAnswer from "./AiAnswer";
import { PROVIDERS, aiInput, aiReady, type AiChoice, type AiDraft } from "./aiDraft";
import ModelField from "./ModelField";
import { firstModel } from "./models";
import type { ReportDraft } from "./reportDraft";
import { CheckRow, FieldRow, Group, Note, Row, SelectRow, SwitchRow } from "./rows";
import { reportProvider, type Problem, type SecurityDraft } from "./securityDraft";
import { computer } from "./securityText";
import { useAsked } from "./useAsked";

interface AiTestProps {
  name: string;
  choice: AiChoice;
  draft: object;
  ready: boolean;
  ownKey: boolean;
}

function AiTest({ name, choice, draft, ready, ownKey }: AiTestProps) {
  const { asked: test, ask } = useAsked<Assessment>(draft);
  return (
    <CheckRow
      label="Try it"
      name={`Test the ${name}`}
      button="Test"
      hint="Sends a drawn picture, not one from your cameras."
      busy={test.kind === "asking" && "Testing…"}
      disabled={!ready}
      failed={test.kind === "failed" ? test.message : null}
      onRun={() => void ask(() => testSecurityAi(aiInput(choice), ownKey))}
    >
      {test.kind === "answered" && <AiAnswer title={`The ${name} answered`} answer={test.answer} />}
    </CheckRow>
  );
}

interface AiFieldsProps {
  id: string;
  forReports?: boolean;
  choice: AiChoice;
  draft: object;
  keySaved: boolean;
  problem: Problem | null;
  onChange: (part: Partial<AiChoice>) => void;
  remote: boolean;
}

function AiFields({ id, forReports = false, choice, draft, keySaved, problem, onChange, remote }: AiFieldsProps) {
  const label = (text: string) => (forReports ? `Report ${/^(API|Claude|Ollama)/.test(text) ? text : text.toLowerCase()}` : text);
  const { provider, model, url, key } = choice;
  const [local, setLocal] = useState<string | null>(null);
  const wrong = (field: string) => (problem?.field === `${id}-${field}` ? problem.message : null);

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
      {provider === "ollama" && (
        <FieldRow id={`${id}-url`} label={label("Ollama URL")} inputMode="url" value={url} placeholder="http://192.168.1.20:11434" wrong={wrong("url")} onChange={(next) => onChange({ url: next })} />
      )}
      {provider === "ollama" && local === url && (
        <Row stacked>
          <Note warning>This Ollama is on the computer that shows the wall, and can make the cameras stutter. Use one on another computer if you can.</Note>
        </Row>
      )}
      <ModelField key={provider} id={`${id}-model`} label={label("Model")} provider={provider} model={model} wrong={wrong("model")} onChange={(name) => onChange({ model: name })} />
      {provider !== "ollama" && (
        <FieldRow
          id={`${id}-key`}
          label={label(provider === "claude-code" ? "Claude Code token" : "API key")}
          hint={
            <>
              {provider === "claude-code" && (
                <>
                  From <code>claude setup-token</code>. Leave it empty if Claude Code is signed in on {computer(remote)}.{" "}
                </>
              )}
              Kept in a file only your desktop account can read.
            </>
          }
          type="password"
          value={key}
          placeholder={keySaved ? "Saved" : ""}
          wrong={wrong("key")}
          onChange={(next) => onChange({ key: next })}
        />
      )}
      <AiTest name={forReports ? "report AI" : "AI"} choice={choice} draft={draft} ready={aiReady(choice, keySaved)} ownKey={forReports} />
    </>
  );
}

interface SecurityAiProps {
  agent: SecurityAgent;
  saved: SecurityAgent;
  draft: SecurityDraft;
  problem: Problem | null;
  onAi: (part: Partial<AiDraft>) => void;
  onReport: (part: Partial<ReportDraft>) => void;
  remote?: boolean;
}

const providers = PROVIDERS.map(({ value, name }) => ({ value, label: name }));

export function LiveAi({ agent, saved, draft: { ai }, problem, onAi, remote = false }: Omit<SecurityAiProps, "onReport">) {
  const choose = (provider: AiProvider) => {
    const known = provider === saved.aiProvider;
    onAi({ provider, model: known ? saved.aiModel : firstModel(provider), url: known ? saved.aiUrl : "", key: "" });
  };
  return (
    <Group
      title="Looks while it happens"
      about={
        <>
          {agent.assessments} of {agent.assessmentLimit} assessments used in the last hour. An AI can be wrong, so look at the pictures yourself. It gets pictures and text only, and cannot do anything on {computer(remote)}.
        </>
      }
    >
      <SelectRow
        id="security-ai"
        label="AI"
        hint="Says whether a person or vehicle is really there and how serious it is, at most once a minute. While the alarm is on, every 5 seconds until it is sure."
        value={ai.provider}
        options={providers}
        onChange={choose}
      />
      <AiFields id="security-ai" choice={ai} draft={ai} keySaved={saved.aiKeySaved && ai.provider === saved.aiProvider} problem={problem} onChange={onAi} remote={remote} />
    </Group>
  );
}

export function ReportAi({ saved, draft, problem, onReport, remote = false }: Omit<SecurityAiProps, "agent" | "onAi">) {
  const { ai, report } = draft;
  const { ai: own, review, reviewer } = report;
  const settings = saved.report;
  const keySaved = saved.aiKeySaved && ai.provider === saved.aiProvider;
  const ownKeySaved = settings.ownAi && settings.aiKeySaved && own?.provider === settings.aiProvider;
  const writer = reportProvider(draft);
  const checker: AiChoice = { ...(own ?? ai), model: reviewer };

  const choose = (provider: AiProvider | "same") => {
    if (provider === "same") return onReport({ ai: null });
    const known = settings.ownAi && provider === settings.aiProvider;
    onReport({ ai: { provider, model: known ? settings.aiModel : firstModel(provider), url: known ? settings.aiUrl : "", key: "" } });
  };

  return (
    <Group title="Reports">
      <SelectRow
        id="report-ai"
        label="AI for reports"
        hint="Says what happened once it is over. Without an AI, a report has only the facts Ruru collected."
        value={own?.provider ?? "same"}
        options={[{ value: "same", label: "Same as above" }, ...providers]}
        onChange={choose}
      />
      {own && <AiFields id="report-ai" forReports choice={own} draft={report} keySaved={ownKeySaved} problem={problem} onChange={(part) => onReport({ ai: { ...own, ...part } })} remote={remote} />}
      <SwitchRow
        id="reviewer"
        label="Have a second AI check each report"
        hint={writer === "none" ? "Choose an AI for reports first." : "It fixes what is wrong and draws what happened. One more question for each report, sent to the same AI provider. If it fails, the first report is kept."}
        checked={review && writer !== "none"}
        disabled={writer === "none"}
        onChange={(on) => onReport({ review: on, reviewer: reviewer || (writer === "claude-code" ? settings.defaultReviewer : "") })}
      />
      {review && writer !== "none" && (
        <>
          <ModelField
            key={writer}
            id="reviewer-model"
            label="Reviewer model"
            provider={writer}
            model={reviewer}
            hint="Best a stronger one than writes the report. It uses the same address and key."
            standard={writer === "claude-code" ? settings.defaultReviewer : undefined}
            wrong={problem?.field === "reviewer-model" ? problem.message : null}
            onChange={(name) => onReport({ reviewer: name })}
          />
          <AiTest name="second AI" choice={checker} draft={draft} ready={aiReady(checker, own ? ownKeySaved : keySaved)} ownKey={own !== null} />
        </>
      )}
    </Group>
  );
}
