import { useState } from "react";
import { signOut, signOutBrowser, type SignedInBrowser } from "../app/bridge";
import { ago, dayOf } from "./times";

interface BrowsersProps {
  browsers: SignedInBrowser[];
  /** Another browser was signed out, leaving these. */
  onChanged: (browsers: SignedInBrowser[]) => void;
  /** This browser was signed out. */
  onSignedOut: () => void;
}

/** Who is signed in, on Settings › Remote access. */
export default function Browsers({ browsers, onChanged, onSignedOut }: BrowsersProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const leave = async (browser: SignedInBrowser) => {
    setBusy(true);
    setError(null);
    try {
      if (browser.current) {
        await signOut();
        return onSignedOut();
      }
      onChanged(await signOutBrowser(browser.id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };

  return (
    <section className="settings-section browser-signed-in" aria-labelledby="signed-in-browsers">
      <h2 id="signed-in-browsers">Signed-in browsers</h2>
      <ul className="browser-list">
        {browsers.map((browser) => (
          <li key={browser.id}>
            <span className="browser-list-about">
              <span>
                <b>{browser.name}</b>
                {browser.current && <span className="browser-tag">This browser</span>}
              </span>
              <span className="field-hint">
                Last used {ago(browser.lastUsed)}. Signed in until {dayOf(browser.until)}.
              </span>
            </span>
            <button type="button" className="browser-button" aria-label={`Sign out ${browser.current ? "this browser" : browser.name}`} disabled={busy} onClick={() => void leave(browser)}>
              Sign out
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <p className="field-hint">
        Don’t recognise one? Sign it out, then choose a new password above. That signs every browser out.
      </p>
    </section>
  );
}
