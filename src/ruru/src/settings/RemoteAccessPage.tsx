import { useEffect, useRef, useState, type ReactNode } from "react";
import { remoteAccess, saveRemoteAccess, type RemoteAccess, type RemoteAccessInput } from "../app/api";
import Button from "../ui/Button";
import PasswordDialog from "./PasswordDialog";
import { FieldRow, Group, Note, Row, Standing, SwitchRow, Wrong } from "./rows";
import { message } from "./securityText";
import SettingsForm from "./SettingsForm";

interface Problem {
  field: string | null;
  message: string;
}

const SIGNS: [RegExp, string][] = [
  [/enter a port/i, "remote-port"],
  [/proxy's IP address/i, "remote-proxy"],
  [/address you will open/i, "remote-address"],
  [/password for remote access|password of at least|password is too long/i, "remote-password"],
];

const problemFrom = (text: string): Problem => ({ field: SIGNS.find(([sign]) => sign.test(text))?.[1] ?? null, message: text });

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
  remote?: boolean;
}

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

export default function RemoteAccessPage({ remote = false }: RemoteAccessPageProps) {
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState<RemoteAccessInput | null>(null);
  const [notice, setNotice] = useState<ReactNode>(null);
  const [saved, setSaved] = useState<RemoteAccess | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (problem?.field) form.current?.querySelector<HTMLElement>(`#${problem.field}`)?.focus();
  }, [problem]);

  useEffect(() => {
    let current = true;
    remoteAccess().then(
      (now) => {
        if (!current) return;
        setSaved(now);
        setDraft(draftOf(now));
      },
      (failure: unknown) => {
        if (current) setProblem({ field: null, message: message(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  const change = (next: Partial<Draft>) => {
    setDraft((now) => now && { ...now, ...next });
    setProblem(null);
    setNotice(null);
  };

  const store = async (input: RemoteAccessInput, password?: string) => {
    const now = await saveRemoteAccess(input, password);
    if (remote && saved) setNotice(outcome(saved, now, input.password !== null));
    setSaved(now);
    setDraft(draftOf(now));
  };

  const save = async () => {
    if (!draft) return;
    const port = /^\d+$/.test(draft.port.trim()) ? Number(draft.port.trim()) : 0;
    if (port < 1024 || port > 65535) return setProblem({ field: "remote-port", message: "Enter a port from 1024 to 65535." });
    setProblem(null);
    const input = { enabled: draft.enabled, address: draft.address, port, proxy: draft.proxy, password: draft.password || null };
    if (remote) return setConfirming(input);
    setSaving(true);
    try {
      await store(input);
    } catch (failure) {
      setProblem(problemFrom(message(failure)));
    }
    setSaving(false);
  };

  const unsaved = draft !== null && saved !== null && JSON.stringify(draft) !== JSON.stringify(draftOf(saved));
  const wrong = (field: string) => (problem?.field === field ? problem.message : null);
  const moves = confirming && saved && (confirming.address.trim() !== saved.address || confirming.port !== saved.port || confirming.proxy.trim() !== saved.proxy);
  return (
    <SettingsForm
      form={form}
      onSave={() => void save()}
      unsaved={unsaved}
      error={draft && problem && !problem.field ? problem.message : null}
      saving={saving}
      disabled={!draft}
      offered={saved !== null && saved.enabled && !saved.running}
      remote={remote}
      onDiscard={() => {
        setDraft(saved && draftOf(saved));
        setProblem(null);
      }}
    >
      {!draft && !problem && <Note>Loading…</Note>}
      {!draft && problem && (
        <Group>
          <Row stacked>
            <Wrong>{problem.message}</Wrong>
            <Button
              onClick={() => {
                setProblem(null);
                setAttempt((now) => now + 1);
              }}
            >
              Try again
            </Button>
          </Row>
        </Group>
      )}
      {draft && saved && (
        <>
          <Group>
            <SwitchRow
              id="remote-enabled"
              label="Change settings from a browser"
              hint="Opens settings, the wall’s layout and saved incidents in a browser, through a reverse proxy you run, such as Caddy. Never your cameras live."
              checked={draft.enabled}
              onChange={(enabled) => change({ enabled })}
            />
            {(notice || saved.running || saved.error) && (
              <Row>
                <div className="settings-row-about" aria-live="polite">
                  {notice && <p className="settings-well">{notice}</p>}
                  {!notice && saved.running && <Standing mood="well">Remote access is on. Ruru is waiting for the proxy on port {saved.port}.</Standing>}
                  {saved.error && <Wrong>{saved.error}</Wrong>}
                </div>
              </Row>
            )}
          </Group>
          {remote && <Note warning>{WARNING}</Note>}
          <Group title="In the browser">
            <FieldRow id="remote-address" label="Address" hint="The https:// address your proxy gives Ruru." size="wide" inputMode="url" value={draft.address} placeholder="https://ruru.example.net" wrong={wrong("remote-address")} onChange={(address) => change({ address })} />
            <FieldRow
              id="remote-password"
              label="Password"
              hint="At least 12 characters. It signs in as the owner. A new password signs everyone out and stops every alert link."
              type="password"
              autoComplete="new-password"
              value={draft.password}
              placeholder={saved.passwordSet ? "Saved" : ""}
              wrong={wrong("remote-password")}
              onChange={(password) => change({ password })}
            />
          </Group>
          <Group title="For the proxy">
            <FieldRow
              id="remote-proxy"
              label="Allowed proxy"
              hint={`The proxy’s IP address. Ruru refuses every other computer. Use 127.0.0.1 when the proxy runs on ${remote ? "Ruru’s" : "this"} computer.`}
              value={draft.proxy}
              placeholder="192.168.1.10"
              wrong={wrong("remote-proxy")}
              onChange={(proxy) => change({ proxy })}
            />
            <FieldRow id="remote-port" label="Port" size="short" inputMode="numeric" value={draft.port} wrong={wrong("remote-port")} onChange={(port) => change({ port })} />
            {saved.certificate && (
              <FieldRow
                id="remote-certificate"
                label="Certificate"
                hint={`Tell the proxy to trust this certificate, for the name ${saved.certificateName}. It is also in ${saved.certificatePath}.`}
                long
                size="wide"
                readOnly
                value={saved.certificate}
                onChange={() => {}}
                onFocus={(event) => event.target.select()}
              />
            )}
          </Group>
        </>
      )}
      {confirming && (
        <PasswordDialog
          danger={!confirming.enabled}
          title={confirming.enabled ? "Change remote access" : "Turn off remote access"}
          action={confirming.enabled ? "Save" : "Turn off"}
          onConfirm={async (password) => {
            try {
              await store(confirming, password);
            } catch (failure) {
              const found = problemFrom(message(failure));
              if (!found.field) throw failure;
              setProblem(found);
            }
          }}
          onClose={() => setConfirming(null)}
        >
          {!confirming.enabled && "Every browser loses Ruru, this one too. You can only turn it on again on Ruru’s computer."}
          {confirming.enabled && moves && WARNING}
          {confirming.enabled && moves && confirming.password && " "}
          {confirming.enabled && confirming.password && "The new password signs everyone out and stops every alert link. Enter the present one below."}
        </PasswordDialog>
      )}
    </SettingsForm>
  );
}
