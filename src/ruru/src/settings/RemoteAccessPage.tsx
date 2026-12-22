import { useEffect, useState, type FormEvent } from "react";
import { remoteAccess, saveRemoteAccess, type RemoteAccess } from "../app/api";

/** The error's message for the user. Commands reject with a string. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The fields as typed. The password is empty until a new one is typed. */
interface Draft {
  enabled: boolean;
  address: string;
  port: string;
  proxy: string;
  password: string;
}

const draftOf = (saved: RemoteAccess): Draft => ({ enabled: saved.enabled, address: saved.address, port: String(saved.port), proxy: saved.proxy, password: "" });

/** Settings › Remote access: changing settings from a browser, through the user's reverse proxy. */
export default function RemoteAccessPage({ onClose }: { onClose: () => void }) {
  const [saved, setSaved] = useState<RemoteAccess | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    remoteAccess().then(
      (now) => {
        if (!current) return;
        setSaved(now);
        setDraft(draftOf(now));
      },
      (failure: unknown) => {
        if (current) setError(message(failure));
      },
    );
    return () => {
      current = false;
    };
  }, []);

  const change = (next: Partial<Draft>) => {
    setDraft((now) => now && { ...now, ...next });
    setError(null);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const port = /^\d+$/.test(draft.port.trim()) ? Number(draft.port.trim()) : 0;
    if (port < 1024 || port > 65535) return setError("Enter a port from 1024 to 65535.");
    setSaving(true);
    setError(null);
    try {
      const now = await saveRemoteAccess({ enabled: draft.enabled, address: draft.address, port, proxy: draft.proxy, password: draft.password || null });
      setSaved(now);
      setDraft(draftOf(now));
    } catch (failure) {
      setError(message(failure));
    }
    setSaving(false);
  };

  return (
    <form className="settings-body" onSubmit={save}>
      <h3 className="settings-title">Remote access</h3>
      <div className="settings-content">
        {draft && saved && (
          <>
            <label className="check">
              <input type="checkbox" checked={draft.enabled} data-autofocus onChange={(event) => change({ enabled: event.target.checked })} />
              Change settings from a browser
            </label>
            <p className="field-hint">
              Opens the Frigate, Home Assistant, Appearance and Updates settings in a browser, through a reverse proxy you run, such as Caddy. It never shows your cameras.
            </p>
            <section className="settings-section" aria-labelledby="remote-browser-title">
              <h4 id="remote-browser-title">In the browser</h4>
              <div className="field">
                <label className="field-label" htmlFor="remote-address">
                  Address
                </label>
                <input id="remote-address" type="text" inputMode="url" value={draft.address} placeholder="https://ruru.example.net" autoComplete="off" spellCheck={false} aria-describedby="remote-address-hint" onChange={(event) => change({ address: event.target.value })} />
                <span id="remote-address-hint" className="field-hint">
                  The https:// address your proxy gives Ruru.
                </span>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="remote-password">
                  Password
                </label>
                <input id="remote-password" type="password" value={draft.password} placeholder={saved.passwordSet ? "Saved" : ""} autoComplete="new-password" aria-describedby="remote-password-hint" onChange={(event) => change({ password: event.target.value })} />
                <span id="remote-password-hint" className="field-hint">
                  At least 12 characters. Saving this page signs every browser out.
                </span>
              </div>
            </section>
            <section className="settings-section" aria-labelledby="remote-proxy-title">
              <h4 id="remote-proxy-title">For the proxy</h4>
              <div className="field-row">
                <div className="field field-grow">
                  <label className="field-label" htmlFor="remote-proxy">
                    Allowed proxy
                  </label>
                  <input id="remote-proxy" type="text" value={draft.proxy} placeholder="192.168.1.10" autoComplete="off" spellCheck={false} aria-describedby="remote-proxy-hint" onChange={(event) => change({ proxy: event.target.value })} />
                </div>
                <div className="field field-port">
                  <label className="field-label" htmlFor="remote-port">
                    Port
                  </label>
                  <input id="remote-port" type="text" inputMode="numeric" value={draft.port} onChange={(event) => change({ port: event.target.value })} />
                </div>
              </div>
              <span id="remote-proxy-hint" className="field-hint">
                The proxy’s IP address. Ruru refuses every other computer. Use 127.0.0.1 when the proxy runs on this computer.
              </span>
              {saved.certificate && (
                <div className="field">
                  <label className="field-label" htmlFor="remote-certificate">
                    Certificate
                  </label>
                  <textarea id="remote-certificate" className="certificate" readOnly rows={5} value={saved.certificate} aria-describedby="remote-certificate-hint" onFocus={(event) => event.target.select()} />
                  <span id="remote-certificate-hint" className="field-hint certificate-path">
                    Tell the proxy to trust this certificate, for the name {saved.certificateName}. It is also in {saved.certificatePath}.
                  </span>
                </div>
              )}
            </section>
            <div className="settings-test" aria-live="polite">
              {saved.running && <p className="test-ok">Remote access is on. Ruru is waiting for the proxy on port {saved.port}.</p>}
              {saved.error && (
                <p className="test-failed" role="alert">
                  {saved.error}
                </p>
              )}
            </div>
          </>
        )}
        {error && (
          <p className="test-failed" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="dialog-foot">
        <button type="button" onClick={onClose}>
          Close
        </button>
        <button type="submit" className="primary" disabled={!draft || saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </footer>
    </form>
  );
}
