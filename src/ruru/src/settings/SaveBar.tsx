import { useContext, useEffect, useRef } from "react";
import Button from "../ui/Button";
import LeaveGuard from "./LeaveGuard";
import { Unsaved } from "./unsaved";

interface SaveBarProps {
  unsaved: boolean;
  where?: string;
  error?: string | null;
  saving?: boolean;
  disabled?: boolean;
  offered?: boolean;
  kept?: boolean;
  remote?: boolean;
  onClose?: () => void;
  onDiscard?: () => void;
}

export default function SaveBar({ unsaved, where, error, saving = false, disabled = false, offered = false, kept = false, remote = false, onClose, onDiscard }: SaveBarProps) {
  const hold = useContext(Unsaved);
  const bar = useRef<HTMLElement>(null);
  const atRisk = unsaved && !saving && !kept;
  const needed = unsaved || saving || offered || Boolean(error);
  useEffect(() => {
    hold?.(atRisk);
    return () => hold?.(false);
  }, [hold, atRisk]);
  useEffect(() => {
    const page = bar.current?.closest<HTMLElement>(".settings-scroll");
    const at = document.activeElement;
    if (!needed && page && at === document.body) page.focus({ preventScroll: true });
    if (needed && page !== at && page?.contains(at)) at?.scrollIntoView?.({ block: "nearest" });
  }, [needed]);

  return (
    <footer ref={bar} className={`settings-save${needed ? " is-needed" : ""}`}>
      <div className="settings-save-about">
        {error && (
          <p className="settings-wrong" role="alert">
            {error}
          </p>
        )}
        <p aria-live="polite">{unsaved && (where ? `Unsaved: ${where}` : "Unsaved changes")}</p>
      </div>
      {needed && (
        <>
          {onDiscard
            ? unsaved && (
                <Button kind="flat" disabled={saving} onClick={onDiscard}>
                  Discard
                </Button>
              )
            : onClose && (
                <Button kind="flat" onClick={onClose}>
                  Cancel
                </Button>
              )}
          <Button kind="main" submit disabled={disabled || saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      )}
      {remote && <LeaveGuard unsaved={atRisk} />}
    </footer>
  );
}
