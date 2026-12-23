import { useContext, useEffect } from "react";
import LeaveGuard from "./LeaveGuard";
import { Unsaved } from "./unsaved";

interface SaveBarProps {
  unsaved: boolean;
  where?: string;
  error?: string | null;
  saving?: boolean;
  disabled?: boolean;
  kept?: boolean;
  remote?: boolean;
  closing?: "Cancel" | "Close";
  onClose?: () => void;
  onDiscard?: () => void;
}

export default function SaveBar({ unsaved, where, error, saving = false, disabled = false, kept = false, remote = false, closing = "Cancel", onClose, onDiscard }: SaveBarProps) {
  const hold = useContext(Unsaved);
  const atRisk = unsaved && !saving && !kept;
  useEffect(() => {
    hold?.(atRisk);
    return () => hold?.(false);
  }, [hold, atRisk]);

  return (
    <footer className={`dialog-foot save-bar${unsaved || error ? " is-needed" : ""}`}>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <span className="save-note" aria-live="polite">
        {unsaved && (where ? `Unsaved: ${where}` : "Unsaved changes")}
      </span>
      {!remote && (
        <button type="button" onClick={onClose}>
          {closing}
        </button>
      )}
      {remote && unsaved && onDiscard && (
        <button type="button" disabled={saving} onClick={onDiscard}>
          Discard
        </button>
      )}
      <button type="submit" className={remote && !unsaved ? undefined : "primary"} disabled={disabled || saving}>
        {saving ? "Saving…" : "Save"}
      </button>
      {remote && <LeaveGuard unsaved={atRisk} />}
    </footer>
  );
}
