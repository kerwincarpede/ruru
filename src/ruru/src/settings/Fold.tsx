import type { ReactNode, Ref } from "react";

interface FoldProps {
  id: string;
  title: string;
  now: string;
  open: boolean;
  unsaved?: boolean;
  remote?: boolean;
  header?: Ref<HTMLButtonElement>;
  onToggle: () => void;
  children: ReactNode;
}

export default function Fold({ id, title, now, open, unsaved = false, remote = false, header, onToggle, children }: FoldProps) {
  const Heading = remote ? "h2" : "h4";
  return (
    <section className={`settings-fold${open ? " is-open" : ""}`}>
      <Heading>
        <button ref={header} type="button" className="settings-fold-head" aria-expanded={open} aria-controls={`${id}-body`} aria-labelledby={`${id}-title`} aria-describedby={`${id}-now`} onClick={onToggle}>
          <span className="settings-fold-about">
            <span id={`${id}-title`}>{title}</span>
            <span id={`${id}-now`} className="settings-fold-now">
              {unsaved && (
                <>
                  <span className="settings-fold-unsaved">Unsaved.</span>{" "}
                </>
              )}
              {now}
            </span>
          </span>
          <svg className="settings-fold-arrow" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <path d="m3.5 6 4.5 4.5L12.5 6" />
          </svg>
        </button>
      </Heading>
      <div id={`${id}-body`} className="settings-fold-body" role="region" aria-labelledby={`${id}-title`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
