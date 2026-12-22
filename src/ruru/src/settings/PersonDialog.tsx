import { useState, type FormEvent } from "react";
import { savePerson, testPersonGotify, type People, type Person, type PersonAccess } from "../app/api";
import Dialog from "../app/Dialog";
import type { Test } from "./ReportSettings";
import { message } from "./securityText";

interface PersonDialogProps {
  person: Person | null;
  alerts: boolean;
  remote: boolean;
  onSaved: (people: People) => void;
  onClose: () => void;
}

const ACCESS: { value: PersonAccess; name: string; about: string }[] = [
  { value: "incidents", name: "Incidents only", about: "Sees and answers incidents, and downloads reports. Nothing else." },
  { value: "admin", name: "Admin", about: "Does everything a browser can, settings too." },
];

export default function PersonDialog({ person, alerts, remote, onSaved, onClose }: PersonDialogProps) {
  const [name, setName] = useState(person?.name ?? "");
  const [access, setAccess] = useState<PersonAccess>(person?.access ?? "incidents");
  const [url, setUrl] = useState(person?.gotifyUrl ?? "");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [test, setTest] = useState<Test>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasToken = person?.gotifyTokenSaved ?? false;
  const tokenSaved = hasToken && url.trim().replace(/\/+$/, "") === person?.gotifyUrl;
  const gotify = { url, token: token || null };

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      await testPersonGotify(person?.id ?? null, gotify);
      setTest({ kind: "ok" });
    } catch (failure) {
      setTest({ kind: "failed", message: message(failure) });
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(await savePerson({ id: person?.id ?? null, name, access, gotify: alerts ? gotify : null }, remote ? password : undefined));
      onClose();
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog title={person ? `Edit ${person.name}` : "Add a person"} className="person-dialog" onClose={() => !busy && onClose()}>
      <form className="person-form" onSubmit={save}>
        <div className="field">
          <label className="field-label" htmlFor="person-name">
            Name
          </label>
          <input id="person-name" type="text" data-autofocus maxLength={40} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </div>
        {person?.owner ? (
          <p className="field-hint">The owner is always an admin. The remote access password signs a device in as the owner.</p>
        ) : (
          <fieldset className="dynamic-priority">
            <legend className="field-label">Access</legend>
            {ACCESS.map((choice) => (
              <label key={choice.value} className="field-check">
                <input type="radio" name="access" checked={access === choice.value} onChange={() => setAccess(choice.value)} />
                <span>{choice.name}</span>
                <span className="field-hint">{choice.about}</span>
              </label>
            ))}
          </fieldset>
        )}
        {alerts && (
          <>
            <div className="field">
              <label className="field-label" htmlFor="person-gotify-url">
                Gotify URL
              </label>
              <input
                id="person-gotify-url"
                type="text"
                inputMode="url"
                value={url}
                placeholder="https://gotify.local"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="person-gotify-url-hint"
                onChange={(event) => {
                  setUrl(event.target.value);
                  setTest({ kind: "idle" });
                }}
              />
              <span id="person-gotify-url-hint" className="field-hint">
                Leave it empty to send them no alerts.
              </span>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="person-gotify-token">
                Application token
              </label>
              <input
                id="person-gotify-token"
                type="password"
                value={token}
                placeholder={tokenSaved ? "Saved" : ""}
                autoComplete="off"
                aria-describedby="person-gotify-token-hint"
                onChange={(event) => {
                  setToken(event.target.value);
                  setTest({ kind: "idle" });
                }}
              />
              <span id="person-gotify-token-hint" className="field-hint">
                {hasToken && !tokenSaved && url.trim() !== "" && "Enter the token again: Ruru never sends the saved one to another URL. "}
                From an application of their own Gotify user. Only that user gets its messages.
              </span>
            </div>
            <div className="settings-test" aria-live="polite">
              <button type="button" disabled={!url.trim() || (!token && !tokenSaved) || test.kind === "testing"} onClick={() => void runTest()}>
                {test.kind === "testing" ? "Testing…" : "Test"}
              </button>
              {test.kind === "ok" && <p className="test-ok">Sent. Check their phone.</p>}
              {test.kind === "failed" && (
                <p className="test-failed" role="alert">
                  {test.message}
                </p>
              )}
            </div>
          </>
        )}
        {remote && (
          <div className="field">
            <label className="field-label" htmlFor="person-password">
              Remote access password
            </label>
            <input id="person-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
        )}
        {error && (
          <p className="test-failed" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim() || (remote && !password)}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
