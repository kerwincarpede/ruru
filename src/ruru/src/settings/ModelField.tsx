import { useEffect, useRef, useState } from "react";
import type { AiProvider } from "../app/api";
import { PROVIDERS } from "./aiDraft";
import { knownModels, modelProblem } from "./models";
import { FieldRow, SelectRow } from "./rows";

const OTHER = "other";

interface ModelFieldProps {
  id: string;
  label: string;
  provider: AiProvider;
  model: string;
  hint?: string;
  standard?: string;
  wrong?: string | null;
  onChange: (model: string) => void;
}

export default function ModelField({ id, label, provider, model, hint, standard, wrong, onChange }: ModelFieldProps) {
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
  const choices = [...known.map((choice) => ({ value: choice.model, label: choice.model === standard ? `${choice.name} (Ruru’s choice)` : choice.name })), { value: OTHER, label: "Other…" }];

  return (
    <>
      {known.length > 0 && <SelectRow id={`${id}-choice`} label={label} hint={hint} value={own ? OTHER : model} options={choices} onChange={choose} />}
      {own && (
        <FieldRow
          id={id}
          field={field}
          label={known.length > 0 ? `${label} name` : label}
          hint={known.length > 0 || !hint ? "One that reads pictures." : `${hint} One that reads pictures.`}
          value={model}
          placeholder={example}
          wrong={problem ?? wrong}
          onChange={type}
          onBlur={() => {
            setLeft(true);
            if (model !== model.trim()) type(model.trim());
          }}
        />
      )}
    </>
  );
}
