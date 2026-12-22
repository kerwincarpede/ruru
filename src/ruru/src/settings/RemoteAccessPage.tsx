import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { remoteAccess, saveRemoteAccess, type RemoteAccess, type RemoteAccessInput } from "../app/api";
import PasswordDialog from "./PasswordDialog";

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

const WARNING = "With a wrong address, port or proxy, no browser can open Ruru, and you can only put it right on Ruru’s computer.";

interface RemoteAccessPageProps {
  /** Closes Settings, in Ruru's window. */
  onClose?: () => void;
  /** The page is open in a browser, which asks for the password before it saves. */
  remote?: boolean;
}

/** What a browser has to know once `now` replaced `before`. */
function outcome(before: RemoteAccess, now: RemoteAccess, newPassword: boolean): ReactNode {
  if (!now.enabled) return "Remote access is off, so this page no longer works. Turn it on again on Ruru’s computer.";
  if (now.address !== before.address) {
    return (
      <>
        Saved. From now on, open Ruru at <a href={now.address}>{now.address}</a>.
      </>
    );
  }
  return newPassword ? "Saved. Sign in with the new password." : "Saved. Remote access starts again in a moment.";
}

/** Settings › Remote access: changing settings from a browser, through the user's reverse proxy. */
export default function RemoteAccessPage({ onClose, remote = false }: RemoteAccessPageProps) {
  const [Title, Section] = remote ? (["h1", "h2"] as const) : (["h3", "h4"] as const);
  const [confirming, setConfirming] = useState<RemoteAccessInput | null>(null);
  const [notice, setNotice] = useState<ReactNode>(null);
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
    setNotice(null);
  };

  const store = async (input: RemoteAccessInput, password?: string) => {
    const now = await saveRemoteAccess(input, password);
    if (remote && saved) setNotice(outcome(saved, now, input.password !== null));
    setSaved(now);
    setDraft(draftOf(now));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const port = /^\d+$/.test(draft.port.trim()) ? Number(draft.port.trim()) : 0;
    if (port < 1024 || port > 65535) return setError("Enter a port from 1024 to 65535.");
    setError(null);
    const input = { enabled: draft.enabled, address: draft.address, port, proxy: draft.proxy, password: draft.password || null };
    if (remote) return setConfirming(input);
    setSaving(true);
    try {
      await store(input);
    } catch (failure) {
      setError(message(failure));
    }
    setSaving(false);
  };

  const form = (
    <form className="settings-body" onSubmit={save}>
      <Title className="settings-title">Remote access</Title>
      <div className="settings-content">
        {draft && saved && (
          <>
            <label className="check">
              <input type="checkbox" checked={draft.enabled} data-autofocus onChange={(event) => change({ enabled: event.target.checked })} />
              Change settings from a browser
            </label>
            <p className="field-hint">
              Lets a browser change Ruru’s settings, arrange the wall and open saved incidents, through a reverse proxy you run, such as Caddy. It never shows your cameras live.
            </p>
            {remote && (
              <p className="security-warning" role="note">
                {WARNING}
              </p>
            )}
            <section className="settings-section" aria-labelledby="remote-browser-title">
              <Section id="remote-browser-title">In the browser</Section>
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
                  At least 12 characters. A new password signs every browser out.
                </span>
              </div>
            </section>
            <section className="settings-section" aria-labelledby="remote-proxy-title">
              <Section id="remote-proxy-title">For the proxy</Section>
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
                The proxy’s IP address. Ruru refuses every other computer. Use 127.0.0.1 when the proxy runs on {remote ? "Ruru’s" : "this"} computer.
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
              {notice && <p className="test-ok">{notice}</p>}
              {!notice && saved.running && <p className="test-ok">Remote access is on. Ruru is waiting for the proxy on port {saved.port}.</p>}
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
        {!remote && (
          <button type="button" onClick={onClose}>
            Close
          </button>
        )}
        <button type="submit" className="primary" disabled={!draft || saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </footer>
    </form>
  );
  const moves = confirming && saved && (confirming.address.trim() !== saved.address || confirming.port !== saved.port || confirming.proxy.trim() !== saved.proxy);
  return (
    <>
      {form}
      {confirming && (
        <PasswordDialog
          title={confirming.enabled ? "Change remote access" : "Turn off remote access"}
          action={confirming.enabled ? "Save" : "Turn off"}
          onConfirm={(password) => store(confirming, password)}
          onClose={() => setConfirming(null)}
        >
          {!confirming.enabled && <p className="security-warning">Every browser loses Ruru, this one too. You can only turn it on again on Ruru’s computer.</p>}
          {confirming.enabled && moves && <p className="security-warning">{WARNING}</p>}
          {confirming.enabled && confirming.password && <p>The new password signs every browser out. Enter the present one below.</p>}
        </PasswordDialog>
      )}
    </>
  );
}
