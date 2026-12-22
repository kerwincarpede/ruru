import { useState, type FormEvent, type ReactNode } from "react";
import Dialog from "../app/Dialog";
import { message } from "./securityText";

interface PasswordDialogProps {
  title: string;
  /** What the button that goes ahead says. */
  action: string;
  /** What happens, or can go wrong, when it does. */
  children?: ReactNode;
  /** Asks for the password of an administrator of Ruru's computer too. */
  administrator?: boolean;
  /** Goes ahead. When it rejects, the dialog stays open and says why. */
  onConfirm: (password: string, administratorPassword: string) => Promise<void>;
  onClose: () => void;
}

/** Asks for the remote access password again, before a browser changes something that needs it. */
export default function PasswordDialog({ title, action, children, administrator = false, onConfirm, onClose }: PasswordDialogProps) {
  const [password, setPassword] = useState("");
  const [administratorPassword, setAdministratorPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm(password, administratorPassword);
      onClose();
    } catch (failure) {
      setAdministratorPassword("");
      setError(message(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog title={title} className="password-dialog" onClose={() => !busy && onClose()}>
      <form onSubmit={submit}>
        {children}
        <div className="field">
          <label className="field-label" htmlFor="confirm-password">
            Remote access password
          </label>
          <input id="confirm-password" type="password" autoComplete="current-password" data-autofocus value={password} onChange={(event) => setPassword(event.target.value)} />
          <span className="field-hint">The one you sign in to this page with.</span>
        </div>
        {administrator && (
          <div className="field">
            <label className="field-label" htmlFor="confirm-administrator">
              Administrator password
            </label>
            <input
              id="confirm-administrator"
              type="password"
              // Browsers save a password in spite of "off", but not a code.
              autoComplete="one-time-code"
              aria-describedby="confirm-administrator-hint"
              value={administratorPassword}
              onChange={(event) => setAdministratorPassword(event.target.value)}
            />
            <span id="confirm-administrator-hint" className="field-hint">
              The password of the account Ruru runs in on its computer. It is used once and never saved.
            </span>
          </div>
        )}
        {error && (
          <p className="test-failed" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-foot">
          <button type="submit" className="primary" disabled={busy || !password || (administrator && !administratorPassword)}>
            {busy ? "Please wait…" : action}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
