import { useId, type ComponentProps, type ReactNode } from "react";
import Button from "../ui/Button";
import Icon from "../ui/Icon";
import Select from "../ui/Select";
import Switch from "../ui/Switch";
import TextField from "../ui/TextField";

interface GroupProps {
  title?: string;
  about?: ReactNode;
  children: ReactNode;
}

export function Group({ title, about, children }: GroupProps) {
  const id = useId();
  return (
    <section className="settings-group" aria-labelledby={title && id}>
      {title && <h3 id={id}>{title}</h3>}
      <div className="settings-rows">{children}</div>
      {about && <p className="settings-about">{about}</p>}
    </section>
  );
}

export function Row({ children, stacked = false }: { children: ReactNode; stacked?: boolean }) {
  return <div className={`settings-row${stacked ? " is-stacked" : ""}`}>{children}</div>;
}

export function Note({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  return (
    <p className={`settings-note${warning ? " is-warning" : ""}`} role={warning ? "note" : undefined}>
      {warning && <Icon name="warning" />}
      <span>{children}</span>
    </p>
  );
}

export function Wrong({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="settings-wrong" role="alert">
      {children}
    </p>
  );
}

export function Standing({ mood, children }: { mood: "well" | "off" | "bad"; children: ReactNode }) {
  return (
    <p className={`settings-standing is-${mood}`} role="status">
      {children}
    </p>
  );
}

interface SwitchRowProps {
  id: string;
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function SwitchRow({ id, label, hint, ...rest }: SwitchRowProps) {
  return (
    <Row>
      <label className="settings-row-about" htmlFor={id}>
        <b>{label}</b>
        {hint && <span id={`${id}-hint`}>{hint}</span>}
      </label>
      <Switch id={id} label={label} describedBy={hint ? `${id}-hint` : undefined} {...rest} />
    </Row>
  );
}

interface SelectRowProps<T extends string> {
  id: string;
  label: string;
  hint?: ReactNode;
  value: T;
  options: { value: T; label: string }[];
  disabled?: boolean;
  wrong?: string | null;
  stacked?: boolean;
  onChange: (value: T) => void;
}

export function SelectRow<T extends string>({ id, label, hint, wrong, stacked = false, ...rest }: SelectRowProps<T>) {
  const about = [hint && `${id}-hint`, wrong && `${id}-wrong`].filter(Boolean).join(" ") || undefined;
  return (
    <div className={`settings-row is-choice${stacked ? " is-stacked" : ""}`}>
      <label className="settings-row-about" htmlFor={id}>
        <b>{label}</b>
        {hint && <span id={`${id}-hint`}>{hint}</span>}
      </label>
      <Select id={id} label={label} describedBy={about} wrong={Boolean(wrong)} {...rest} />
      {wrong && <Wrong id={`${id}-wrong`}>{wrong}</Wrong>}
    </div>
  );
}

interface FieldRowProps extends Omit<ComponentProps<typeof TextField>, "size"> {
  id: string;
  size?: "short" | "wide";
}

export function FieldRow({ size, ...rest }: FieldRowProps) {
  return (
    <div className={`settings-row is-field${size ? ` is-${size}` : ""}`}>
      <TextField autoComplete="off" autoCapitalize="none" spellCheck={false} {...rest} />
    </div>
  );
}

interface CheckRowProps {
  label: string;
  button: string;
  name?: string;
  hint?: ReactNode;
  busy?: string | false;
  disabled?: boolean;
  main?: boolean;
  well?: ReactNode;
  failed?: string | null;
  onRun: () => void;
  children?: ReactNode;
}

export function CheckRow({ label, button, name, hint, busy = false, disabled = false, main = false, well, failed, onRun, children }: CheckRowProps) {
  return (
    <div className="settings-row is-check">
      <div className="settings-row-about">
        <b>{label}</b>
        {hint && <span>{hint}</span>}
        <div aria-live="polite">
          {well && <p className="settings-well">{well}</p>}
          {failed && <Wrong>{failed}</Wrong>}
        </div>
      </div>
      <Button kind={main ? "main" : undefined} aria-label={name} disabled={disabled || busy !== false} onClick={onRun}>
        {busy || button}
      </Button>
      {children && (
        <div className="settings-row-more" aria-live="polite">
          {children}
        </div>
      )}
    </div>
  );
}

export interface Tick {
  value: string;
  label: string;
  title?: string;
}

interface TicksProps {
  id?: string;
  label: string;
  hint?: ReactNode;
  every?: { label: string; checked: boolean; onChange: (checked: boolean) => void };
  ticks: Tick[];
  chosen: string[];
  wrong?: string | null;
  onToggle: (value: string, on: boolean) => void;
  before?: ReactNode;
  after?: ReactNode;
}

export function Ticks({ id, label, hint, every, ticks, chosen, wrong, onToggle, before, after }: TicksProps) {
  const own = useId();
  const about = [hint && `${own}-hint`, wrong && `${own}-wrong`].filter(Boolean).join(" ") || undefined;
  const first = every ? undefined : id;
  return (
    <div role="group" className="settings-row is-stacked settings-ticks" aria-labelledby={`${own}-label`} aria-describedby={about}>
      <b id={`${own}-label`}>{label}</b>
      {hint && (
        <p id={`${own}-hint`} className="settings-ticks-hint">
          {hint}
        </p>
      )}
      {before}
      {every && (
        <label className="settings-tick">
          <input id={id} type="checkbox" checked={every.checked} onChange={(event) => every.onChange(event.target.checked)} />
          <span>{every.label}</span>
        </label>
      )}
      {!every?.checked && ticks.length > 0 && (
        <div className="settings-tick-grid">
          {ticks.map((tick, index) => (
            <label key={tick.value} className="settings-tick" title={tick.title}>
              <input id={index === 0 ? first : undefined} type="checkbox" checked={chosen.includes(tick.value)} onChange={(event) => onToggle(tick.value, event.target.checked)} />
              <span>{tick.label}</span>
            </label>
          ))}
        </div>
      )}
      {after}
      {wrong && <Wrong id={`${own}-wrong`}>{wrong}</Wrong>}
    </div>
  );
}
