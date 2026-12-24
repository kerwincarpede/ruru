import "./ui.css";
import { useContext, useMemo } from "react";
import Icon from "./Icon";
import Name from "./Name";
import { Names } from "./names";

interface SelectProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  id?: string;
  disabled?: boolean;
  describedBy?: string;
  wrong?: boolean;
  className?: string;
}

export default function Select<T extends string>({ label, value, options, onChange, id, disabled, describedBy, wrong = false, className = "" }: SelectProps<T>) {
  const others = useContext(Names);
  const choices = JSON.stringify(options.map((option) => option.label));
  const names = useMemo(() => new Set([...others, ...(JSON.parse(choices) as string[])]), [others, choices]);
  const chosen = options.find((option) => option.value === value);
  return (
    <span className={`select ${className}`.trim()}>
      <select id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={wrong || undefined} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <span className="select-value" aria-hidden="true">
        <Names value={names}>
          <Name oneLine>{chosen?.label ?? ""}</Name>
        </Names>
      </span>
      <Icon name="chevron-down" />
    </span>
  );
}
