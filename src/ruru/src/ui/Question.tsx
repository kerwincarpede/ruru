import "./ui.css";
import { useId, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Button from "./Button";
import type { IconName } from "./Icon";
import { useCoverMessage } from "./message";
import { useModal } from "./useModal";

interface QuestionProps {
  title: string;
  about?: ReactNode;
  yes?: string;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
  no?: string;
  asks?: boolean;
  busy?: boolean;
  onYes?: () => void;
  onNo: () => void;
  onLeave?: () => void;
  children?: ReactNode;
}

export default function Question({ title, about, yes, icon, danger = false, disabled = false, no = "Cancel", asks = false, busy = false, onYes, onNo, onLeave = onNo, children }: QuestionProps) {
  const leave = () => !busy && onLeave();
  const box = useModal<HTMLDivElement>(leave);
  useCoverMessage();
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!disabled && !busy) onYes?.();
  };
  const inside = (
    <>
      <header>
        <h2 id={id}>{title}</h2>
        {about && <p>{about}</p>}
      </header>
      {children && <div className="question-body">{children}</div>}
      <footer>
        <Button autoFocusHere disabled={busy} onClick={onNo}>
          {no}
        </Button>
        {yes && (
          <Button kind={danger ? "danger" : "main"} icon={icon} submit={asks} disabled={disabled || busy} onClick={asks ? undefined : onYes}>
            {yes}
          </Button>
        )}
      </footer>
    </>
  );
  return createPortal(
    <div
      className="scrim is-question"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) leave();
      }}
    >
      <div ref={box} className="question" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        {asks ? (
          <form noValidate onSubmit={submit}>
            {inside}
          </form>
        ) : (
          inside
        )}
      </div>
    </div>,
    document.body,
  );
}
