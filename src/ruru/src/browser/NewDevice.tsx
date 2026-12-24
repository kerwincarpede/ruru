import { useEffect, useState } from "react";
import { signInWithCode } from "../app/bridge";
import { message } from "../settings/securityText";
import Button from "../ui/Button";
import { HOME } from "./address";
import { replacePath, takeCode } from "./history";
import Lone from "./Lone";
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
    <Lone mood={error ? "puzzled" : "awake"} title="Add this device">
      {error ? <p role="alert">{error}</p> : <p>This browser then opens Ruru without a password.</p>}
      <div className="alone-ways">
        {code && (
          <Button kind="main" disabled={busy} onClick={() => void add()}>
            {busy ? "Signing in" : error ? "Try again" : "Sign in"}
          </Button>
        )}
        {error && <Button onClick={home}>Open Ruru</Button>}
      </div>
    </Lone>
  );
}
