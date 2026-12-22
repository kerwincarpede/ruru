import { useState } from "react";
import { signOut, signOutBrowser, type SignedInBrowser } from "../app/bridge";
import { ago, dayOf } from "./times";

interface BrowsersPageProps {
  browsers: SignedInBrowser[];
  /** Another browser was signed out, leaving these. */
  onChanged: (browsers: SignedInBrowser[]) => void;
  /** This browser was signed out. */
  onSignedOut: () => void;
}

/** Settings › Remote access in the browser: who is signed in. */
export default function BrowsersPage({ browsers, onChanged, onSignedOut }: BrowsersPageProps) {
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
    <div className="settings-body">
      <h1 className="settings-title">Remote access</h1>
      <div className="settings-content">
        <section className="settings-section" aria-labelledby="signed-in-browsers">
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
            Don’t recognise one? Sign it out, then choose a new password in Settings → Remote access on Ruru’s computer. That signs every browser out.
          </p>
        </section>
      </div>
    </div>
  );
}
