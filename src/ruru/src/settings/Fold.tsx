import type { ReactNode, Ref } from "react";
import Icon from "../ui/Icon";

interface FoldProps {
  id: string;
  title: string;
  now: ReactNode;
  open: boolean;
  unsaved?: boolean;
  face?: string;
  notice?: ReactNode;
  header?: Ref<HTMLButtonElement>;
  onToggle: () => void;
  children: ReactNode;
}

export default function Fold({ id, title, now, open, unsaved = false, face, notice, header, onToggle, children }: FoldProps) {
  return (
    <section className={`settings-fold${open ? " is-open" : ""}${face ? " has-face" : ""}`}>
      <h4>
        <button ref={header} type="button" aria-expanded={open} aria-controls={`${id}-body`} aria-labelledby={`${id}-title`} aria-describedby={`${id}-now`} onClick={onToggle}>
          {face && (
            <span className="settings-face" aria-hidden="true">
              {face}
            </span>
          )}
          <span className="settings-row-about">
            <b id={`${id}-title`}>{title}</b>
            <span id={`${id}-now`}>
              {unsaved && (
                <>
                  <span className="settings-fold-unsaved">Unsaved.</span>{" "}
                </>
              )}
              {now}
            </span>
          </span>
          <Icon name="chevron-down" />
        </button>
      </h4>
      {notice}
      <div id={`${id}-body`} className="settings-fold-body" role="region" aria-labelledby={`${id}-title`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
