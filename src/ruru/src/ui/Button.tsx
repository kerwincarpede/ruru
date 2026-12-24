import "./ui.css";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { buttonClass, type ButtonKind } from "./buttonClass";
import Icon, { type IconName } from "./Icon";

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "type" | "aria-pressed" | "aria-label">;

interface Common extends Native {
  kind?: ButtonKind;
  pressed?: boolean;
  submit?: boolean;
  autoFocusHere?: boolean;
  className?: string;
}

interface ButtonProps extends Common {
  icon?: IconName;
  iconAfter?: IconName;
  children: ReactNode;
}

interface IconButtonProps extends Common {
  icon: IconName;
  label: string;
  hint?: string;
}

function shared({ kind, pressed, submit = false, autoFocusHere = false, className, ...rest }: Common) {
  return { ...rest, type: submit ? ("submit" as const) : ("button" as const), className: buttonClass(kind, className), "aria-pressed": pressed, "data-autofocus": autoFocusHere || undefined };
}

export default function Button({ icon, iconAfter, children, ...rest }: ButtonProps) {
  return (
    <button {...shared(rest)}>
      {icon && <Icon name={icon} />}
      {children}
      {iconAfter && <Icon name={iconAfter} />}
    </button>
  );
}

export function IconButton({ icon, label, hint, className = "", ...rest }: IconButtonProps) {
  return (
    <button title={hint ?? label} {...shared({ ...rest, className: `is-square ${className}`.trim() })} aria-label={label}>
      <Icon name={icon} />
    </button>
  );
}
