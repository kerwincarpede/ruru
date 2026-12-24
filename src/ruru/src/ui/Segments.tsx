import "./ui.css";
import Icon, { type IconName } from "./Icon";

export interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

interface SegmentsProps<T extends string> {
  label: string;
  value: T;
  options: Segment<T>[];
  onChange: (value: T) => void;
  className?: string;
}

export default function Segments<T extends string>({ label, value, options, onChange, className = "" }: SegmentsProps<T>) {
  return (
    <div className={`segments ${className}`.trim()} role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} aria-label={option.icon && option.label} title={option.icon && option.label} onClick={() => onChange(option.value)}>
          {option.icon ? <Icon name={option.icon} /> : option.label}
        </button>
      ))}
    </div>
  );
}
