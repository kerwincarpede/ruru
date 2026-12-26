import { useState, type ReactNode } from "react";
import Question from "../ui/Question";
import TextField from "../ui/TextField";
import { Wrong } from "./rows";
import { message } from "./securityText";

interface PasswordDialogProps {
  title: string;
  action: string;
  danger?: boolean;
  children?: ReactNode;
  administrator?: boolean;
  onConfirm: (password: string, administratorPassword: string) => Promise<void>;
  onClose: () => void;
}

export default function PasswordDialog({ title, action, danger = false, children, administrator = false, onConfirm, onClose }: PasswordDialogProps) {
  const [password, setPassword] = useState("");
  const [administratorPassword, setAdministratorPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(null);
  };

  const confirm = async () => {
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
    <Question
      asks
      title={title}
      about={children}
      danger={danger}
      yes={busy ? "Please wait…" : action}
      busy={busy}
      disabled={!password || (administrator && !administratorPassword)}
      onYes={() => void confirm()}
      onNo={onClose}
    >
      <div className="settings-ask">
        <TextField
          id="confirm-password"
          label="Remote access password"
          hint="The one set in Remote access."
          type="password"
          autoComplete="current-password"
          data-autofocus
          value={password}
          readOnly={busy}
          onChange={change(setPassword)}
        />
        {administrator && (
          <TextField
            id="confirm-administrator"
            label="Administrator password"
            hint="The password of the account Ruru runs in on its computer. It is used once and never saved."
            type="password"
            autoComplete="one-time-code"
            value={administratorPassword}
            readOnly={busy}
            onChange={change(setAdministratorPassword)}
          />
        )}
        {error && <Wrong>{error}</Wrong>}
      </div>
    </Question>
  );
}
