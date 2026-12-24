import "./ui.css";
import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import Icon from "./Icon";

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement | HTMLTextAreaElement>, "onChange" | "className" | "value"> {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  field?: Ref<HTMLInputElement>;
  wrong?: string | null;
  long?: boolean;
}

export default function TextField({ label, value, onChange, hint, field, wrong, long = false, id, ...rest }: TextFieldProps) {
  const own = useId();
  const name = id ?? own;
  const about = [hint && `${name}-hint`, wrong && `${name}-wrong`].filter(Boolean).join(" ") || undefined;
  const props = { ...rest, id: name, className: "text-field", value, "aria-invalid": wrong ? true : undefined, "aria-describedby": about };
  return (
    <div className="field-box">
      <label htmlFor={name}>{label}</label>
      {long ? <textarea {...props} onChange={(event) => onChange(event.target.value)} /> : <input ref={field} type="text" {...props} onChange={(event) => onChange(event.target.value)} />}
      {hint && <p id={`${name}-hint`}>{hint}</p>}
      {wrong && (
        <p id={`${name}-wrong`} className="is-wrong" role="alert">
          {wrong}
        </p>
      )}
    </div>
  );
}

interface SearchProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

export function Search({ label, value, onChange, className = "" }: SearchProps) {
  return (
    <div className={`search ${className}`.trim()}>
      <Icon name="search" />
      <input type="search" placeholder="Search" aria-label={label} autoComplete="off" enterKeyHint="search" value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
