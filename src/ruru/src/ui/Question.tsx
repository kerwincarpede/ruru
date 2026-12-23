import "./ui.css";
import { useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Button from "./Button";
import type { IconName } from "./Icon";
import { useModal } from "./useModal";

interface QuestionProps {
  title: string;
  about?: ReactNode;
  yes: string;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
  no?: string;
  onYes: () => void;
  onNo: () => void;
  children?: ReactNode;
}

export default function Question({ title, about, yes, icon, danger = false, disabled = false, no = "Cancel", onYes, onNo, children }: QuestionProps) {
  const box = useModal<HTMLDivElement>(onNo);
  const id = useId();
  return createPortal(
    <div
      className="scrim is-question"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onNo();
      }}
    >
      <div ref={box} className="question" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        <header>
          <h2 id={id}>{title}</h2>
          {about && <p>{about}</p>}
        </header>
        {children && <div className="question-body">{children}</div>}
        <footer>
          <Button autoFocusHere onClick={onNo}>
            {no}
          </Button>
          <Button kind={danger ? "danger" : "main"} icon={icon} disabled={disabled} onClick={onYes}>
            {yes}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
