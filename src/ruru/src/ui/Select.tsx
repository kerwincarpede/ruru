import "./ui.css";
import Icon from "./Icon";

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
  return (
    <span className={`select ${className}`.trim()}>
      <select id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={wrong || undefined} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <Icon name="chevron-down" />
    </span>
  );
}
