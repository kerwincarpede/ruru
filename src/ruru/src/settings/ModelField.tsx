import { useEffect, useRef, useState } from "react";
import type { AiProvider } from "../app/api";
import { PROVIDERS } from "./aiDraft";
import { knownModels, modelProblem } from "./models";

const OTHER = "other";

interface ModelFieldProps {
  id: string;
  label: string;
  provider: AiProvider;
  model: string;
  hint: string;
  standard?: string;
  invalid?: boolean;
  onChange: (model: string) => void;
}

export default function ModelField({ id, label, provider, model, hint, standard, invalid = false, onChange }: ModelFieldProps) {
  const known = knownModels(provider);
  const example = standard || (known[0]?.model ?? PROVIDERS.find(({ value }) => value === provider)?.example ?? "");
  const [typed, setTyped] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const asked = useRef(false);
  const own = typed === model || !known.some((choice) => choice.model === model);
  const problem = left && own ? modelProblem(model, example) : null;

  useEffect(() => {
    if (own && asked.current) field.current?.focus();
    asked.current = false;
  }, [own]);

  const type = (text: string) => {
    setTyped(text);
    onChange(text);
  };
  const choose = (choice: string) => {
    setLeft(false);
    if (choice === OTHER) {
      asked.current = true;
      return type("");
    }
    setTyped(null);
    onChange(choice);
  };

  return (
    <div className="field field-grow">
      <label className="field-label" htmlFor={known.length > 0 ? `${id}-choice` : id}>
        {label}
      </label>
      {known.length > 0 && (
        <select id={`${id}-choice`} aria-describedby={`${id}-hint`} value={own ? OTHER : model} onChange={(event) => choose(event.target.value)}>
          {known.map((choice) => (
            <option key={choice.model} value={choice.model}>
              {choice.model === standard ? `${choice.name} (Ruru’s choice)` : choice.name}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </select>
      )}
      {own && (
        <input
          ref={field}
          id={id}
          type="text"
          aria-label={known.length > 0 ? `${label} name` : undefined}
          aria-describedby={`${id}-problem ${id}-hint`}
          aria-invalid={invalid || problem !== null || undefined}
          value={model}
          placeholder={example}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => type(event.target.value)}
          onBlur={() => {
            setLeft(true);
            if (model !== model.trim()) type(model.trim());
          }}
        />
      )}
      <span id={`${id}-problem`} className="field-problem" aria-live="polite">
        {problem}
      </span>
      <span id={`${id}-hint`} className="field-hint">
        {hint}
      </span>
    </div>
  );
}
