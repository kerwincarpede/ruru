import { useState } from "react";
import { savePerson, testPersonGotify, type People, type Person, type PersonAccess } from "../app/api";
import Button from "../ui/Button";
import Question from "../ui/Question";
import Segments from "../ui/Segments";
import TextField from "../ui/TextField";
import { Wrong } from "./rows";
import { message, type Test } from "./securityText";

interface PersonDialogProps {
  person: Person | null;
  alerts: boolean;
  remote: boolean;
  onSaved: (people: People) => void;
  onClose: () => void;
}

const ACCESS: { value: PersonAccess; label: string; about: string }[] = [
  { value: "incidents", label: "Incidents only", about: "Sees and answers incidents, and downloads reports. Nothing else." },
  { value: "admin", label: "Admin", about: "Does everything a browser can, settings too." },
];

const SIGNS: [RegExp, string][] = [
  [/\bname\b/i, "name"],
  [/application token/i, "token"],
  [/gotify URL/i, "url"],
  [/password/i, "password"],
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
  const field = error && SIGNS.find(([sign, field]) => sign.test(error) && (alerts || (field !== "url" && field !== "token")) && (remote || field !== "password"))?.[1];
  const wrong = (one: string) => (field === one ? error : null);
  const changing = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(null);
  };
  const changingGotify = (set: (value: string) => void) => (value: string) => {
    changing(set)(value);
    setTest({ kind: "idle" });
  };

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      await testPersonGotify(person?.id ?? null, gotify);
      setTest({ kind: "ok" });
    } catch (failure) {
      setTest({ kind: "failed", message: message(failure) });
    }
  };
  const save = async () => {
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
    <Question
      asks
      title={person ? `Edit ${person.name}` : "Add a person"}
      yes={busy ? "Saving…" : "Save"}
      busy={busy}
      disabled={!name.trim() || (remote && !password)}
      onYes={() => void save()}
      onNo={onClose}
    >
      <div className="settings-ask">
        <TextField id="person-name" label="Name" data-autofocus={!person || undefined} maxLength={40} autoComplete="off" value={name} wrong={wrong("name")} onChange={changing(setName)} />
        {person?.owner ? (
          <p className="settings-ask-note">The owner is always an admin. The remote access password signs a device in as the owner.</p>
        ) : (
          <div className="field-box">
            <b>Access</b>
            <Segments label="Access" value={access} options={ACCESS} onChange={setAccess} />
            <p aria-live="polite">{ACCESS.find(({ value }) => value === access)?.about}</p>
          </div>
        )}
        {alerts && (
          <>
            <TextField
              id="person-gotify-url"
              label="Gotify URL"
              hint="Leave it empty to send them no alerts."
              inputMode="url"
              placeholder="https://gotify.local"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={url}
              wrong={wrong("url")}
              onChange={changingGotify(setUrl)}
            />
            <TextField
              id="person-gotify-token"
              label="Application token"
              hint={`${hasToken && !tokenSaved && url.trim() !== "" ? "Enter the token again: Ruru never sends the saved one to another URL. " : ""}From an application of their own Gotify user. Only that user gets its messages.`}
              type="password"
              placeholder={tokenSaved ? "Saved" : ""}
              autoComplete="off"
              value={token}
              wrong={wrong("token")}
              onChange={changingGotify(setToken)}
            />
            <div className="settings-ask-test" aria-live="polite">
              <Button disabled={!url.trim() || (!token && !tokenSaved) || test.kind === "testing"} onClick={() => void runTest()}>
                {test.kind === "testing" ? "Testing…" : "Test"}
              </Button>
              {test.kind === "ok" && <p className="settings-well">Sent. Check their phone.</p>}
              {test.kind === "failed" && <Wrong>{test.message}</Wrong>}
            </div>
          </>
        )}
        {remote && <TextField id="person-password" label="Remote access password" type="password" autoComplete="current-password" value={password} wrong={wrong("password")} onChange={changing(setPassword)} />}
        {error && !field && <Wrong>{error}</Wrong>}
      </div>
    </Question>
  );
}
