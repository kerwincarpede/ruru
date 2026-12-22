import { useEffect, useRef, useState, type FormEvent } from "react";
import { signIn } from "../app/bridge";
import Owl, { type OwlMood } from "../app/Owl";
import { calm, gesture, lookAt } from "./gaze";

const WAKE_MS = 650;
const LEAVE_MS = 520;

export default function SignIn({ onSignedIn, expired = false }: { onSignedIn: () => void; expired?: boolean }) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mood, setMood] = useState<OwlMood>("asleep");
  const [leaving, setLeaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setMood((now) => (now === "asleep" ? "awake" : now)), WAKE_MS);
    const follow = (event: PointerEvent) => {
      if (event.pointerType === "mouse") lookAt({ x: event.clientX, y: event.clientY });
    };
    window.addEventListener("pointermove", follow);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", follow);
    };
  }, []);

  const type = (value: string) => {
    setPassword(value);
    setError(null);
    setMood(value ? "closed" : "awake");
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(password, keep);
      if (calm()) return onSignedIn();
      setMood("awake");
      setLeaving(true);
      lookAt(null);
      window.setTimeout(onSignedIn, LEAVE_MS);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
      setMood("puzzled");
      gesture(false);
      field.current?.select();
    }
  };
  return (
    <main className={`browser browser-alone${leaving ? " is-leaving" : ""}`}>
      <Owl mood={mood} className="browser-owl" />
      <h1>{expired ? "This link has expired" : "Ruru"}</h1>
      {expired && (
        <p className="browser-expired muted">
          Alert links stop working 24 hours after their incident ends, or sooner after a new remote access password or when the person or incident is removed. Sign in to open Ruru.
        </p>
      )}
      <form className="browser-sign-in" onSubmit={submit}>
        <div className="field">
          <label className="field-label" htmlFor="sign-in-password">
            Remote access password
          </label>
          <input
            ref={field}
            id="sign-in-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            aria-invalid={error !== null || undefined}
            aria-describedby={error === null ? undefined : "sign-in-error"}
            value={password}
            onChange={(event) => type(event.target.value)}
            onBlur={() => setMood((now) => (now === "closed" ? "awake" : now))}
            onFocus={() => password && setMood((now) => (now === "awake" ? "closed" : now))}
          />
        </div>
        <label className="browser-tick">
          <input type="checkbox" checked={keep} aria-describedby="sign-in-keep-hint" onChange={(event) => setKeep(event.target.checked)} />
          Keep me signed in
        </label>
        <p id="sign-in-keep-hint" className="field-hint">
          Until you have not opened Ruru here for 400 days. Otherwise for 12 hours.
        </p>
        {error && (
          <p className="test-failed" role="alert" id="sign-in-error">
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
