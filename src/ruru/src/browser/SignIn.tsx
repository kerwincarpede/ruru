import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { signIn } from "../app/bridge";
import type { OwlMood } from "../app/Owl";
import Button from "../ui/Button";
import TextField from "../ui/TextField";
import { calm, gesture, lookAt } from "./gaze";
import Lone from "./Lone";

const WAKE_MS = 650;
const LEAVE_MS = 520;

export default function SignIn({ onSignedIn, expired = false }: { onSignedIn: () => void; expired?: boolean }) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mood, setMood] = useState<OwlMood>("asleep");
  const [leaving, setLeaving] = useState(false);
  const id = useId();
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
    if (!password || busy) return;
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
      field.current?.focus();
      field.current?.select();
    }
  };
  return (
    <Lone mood={mood} title={expired ? "This link has expired" : "Ruru"} leaving={leaving}>
      {expired && <p>Links in alerts work for up to 24 hours after their incident ends. Sign in to open Ruru.</p>}
      <form onSubmit={submit}>
        <TextField
          label="Remote access password"
          field={field}
          type="password"
          autoComplete="current-password"
          autoFocus
          readOnly={busy}
          wrong={error}
          value={password}
          onChange={type}
          onBlur={() => setMood((now) => (now === "closed" ? "awake" : now))}
          onFocus={() => password && setMood((now) => (now === "awake" ? "closed" : now))}
        />
        <label className="alone-keep">
          <input type="checkbox" disabled={busy} checked={keep} aria-labelledby={`${id}-keep`} aria-describedby={`${id}-how-long`} onChange={(event) => setKeep(event.target.checked)} />
          <b id={`${id}-keep`}>Keep me signed in</b>
          <small id={`${id}-how-long`}>{keep ? "Until you stay away for 400 days" : "For 12 hours"}</small>
        </label>
        <Button submit kind="main" disabled={!password || busy}>
          {busy ? "Signing in" : "Sign in"}
        </Button>
      </form>
    </Lone>
  );
}
