import { useEffect, useState } from "react";
import { signInWithCode } from "../app/bridge";
import Owl from "../app/Owl";
import { message } from "../settings/securityText";
import { HOME } from "./address";
import { replacePath, takeCode } from "./history";
import { useTitle } from "./title";

export default function NewDevice({ onSignedIn }: { onSignedIn: () => void }) {
  const [{ code, forget }, setLink] = useState(takeCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(code ? null : "This link has no code in it. Ask for a new one.");
  useTitle("Add this device");
  useEffect(() => {
    const onHash = () => {
      if (window.location.hash.length <= 1) return;
      setLink(takeCode());
      setError(null);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const home = () => {
    replacePath(HOME);
    onSignedIn();
  };
  const add = async () => {
    if (!code) return;
    setBusy(true);
    setError(null);
    try {
      await signInWithCode(code);
      forget();
      home();
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  };
  return (
    <main className="browser browser-alone">
      <Owl mood={error ? "puzzled" : "awake"} className="browser-owl" />
      <h1>Add this device</h1>
      <div className="browser-sign-in">
        {error ? (
          <p className="test-failed" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted">This browser then opens Ruru without a password.</p>
        )}
        {code && (
          <button type="button" className="browser-button is-primary" disabled={busy} onClick={() => void add()}>
            {busy ? "Signing in…" : error ? "Try again" : "Sign in"}
          </button>
        )}
        {error && (
          <button type="button" className="browser-button" onClick={home}>
            Open Ruru
          </button>
        )}
      </div>
    </main>
  );
}
