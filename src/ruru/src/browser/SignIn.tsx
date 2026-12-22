import { useState, type FormEvent } from "react";
import { signIn } from "../app/bridge";
import Owl from "../app/Owl";

/** Asks for the remote access password. The address stays, so the page it names opens next. */
export default function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(password, keep);
      onSignedIn();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };
  return (
    <main className="browser browser-alone">
      <Owl mood="awake" className="browser-owl" />
      <h1>Ruru</h1>
      <form className="browser-sign-in" onSubmit={submit}>
        <div className="field">
          <label className="field-label" htmlFor="sign-in-password">
            Remote access password
          </label>
          <input id="sign-in-password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
        </div>
        <div className="field-check">
          <input id="sign-in-keep" type="checkbox" checked={keep} aria-describedby="sign-in-keep-hint" onChange={(event) => setKeep(event.target.checked)} />
          <label className="field-label" htmlFor="sign-in-keep">
            Keep me signed in
          </label>
          <span id="sign-in-keep-hint" className="field-hint">
            For 30 days in this browser. Otherwise for 12 hours.
          </span>
        </div>
        {error && (
          <p className="test-failed" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="browser-button is-primary" disabled={!password || busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
