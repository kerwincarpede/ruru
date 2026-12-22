import { useEffect, useRef, useState, type FormEvent } from "react";
import { signIn } from "../app/bridge";
import Owl, { type OwlMood } from "../app/Owl";
import { calm, gesture, lookAt } from "./gaze";

/** How long the owl sleeps after the page opens, and how long it looks out once signed in. */
const WAKE_MS = 650;
const LEAVE_MS = 520;

/** Asks for the remote access password. The address stays, so the page it names opens next. */
export default function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(false);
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
    // The owl does not peek at a password.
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
      <h1>Ruru</h1>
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
          For 30 days in this browser. Otherwise for 12 hours.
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
