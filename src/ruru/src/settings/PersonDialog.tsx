import { useState } from "react";
import { people, savePerson, testPersonGotify, type People, type Person, type PersonAccess } from "../app/api";
import Button from "../ui/Button";
import Question from "../ui/Question";
import Segments from "../ui/Segments";
import TextField from "../ui/TextField";
import { useEdits } from "./edits";
import { Wrong } from "./rows";
import { message } from "./securityText";
import { useConnectionTest } from "./useConnectionTest";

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

const draftOf = (person: Person | null) => ({
  name: person?.name ?? "",
  access: person?.access ?? ("incidents" as PersonAccess),
  gotify: { url: person?.gotifyUrl ?? "", token: "" },
});

export default function PersonDialog({ person, alerts, remote, onSaved, onClose }: PersonDialogProps) {
  const edits = useEdits(draftOf(person));
  const { name, access } = edits.draft;
  const { url, token } = edits.draft.gotify;
  const [password, setPassword] = useState("");
  const { test, run, reset } = useConnectionTest();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasToken = person?.gotifyTokenSaved ?? false;
  const tokenSaved = hasToken && url.trim().replace(/\/+$/, "") === person?.gotifyUrl;
  const typed = ({ url, token }: typeof edits.draft.gotify) => ({ url, token: token || null });
  const field = error && SIGNS.find(([sign, field]) => sign.test(error) && (alerts || (field !== "url" && field !== "token")) && (remote || field !== "password"))?.[1];
  const wrong = (one: string) => (field === one ? error : null);
  const change = (next: Partial<typeof edits.draft>) => {
    edits.change(next);
    setError(null);
    if (next.gotify) reset();
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const newest = person && (await people()).people.find(({ id }) => id === person.id);
      const { gotify, ...now } = edits.onto(draftOf(newest ?? person)).draft;
      onSaved(await savePerson({ id: person?.id ?? null, ...now, gotify: alerts ? typed(gotify) : null }, remote ? password : undefined));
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
        <TextField id="person-name" label="Name" data-autofocus={!person || undefined} maxLength={40} autoComplete="off" value={name} wrong={wrong("name")} onChange={(next) => change({ name: next })} />
        {person?.owner ? (
          <p className="settings-ask-note">The owner is always an admin. The remote access password signs a device in as the owner.</p>
        ) : (
          <div className="field-box">
            <b>Access</b>
            <Segments label="Access" value={access} options={ACCESS} onChange={(next) => edits.change({ access: next })} />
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
              onChange={(next) => change({ gotify: { url: next, token } })}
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
              onChange={(next) => change({ gotify: { url, token: next } })}
            />
            <div className="settings-ask-test" aria-live="polite">
              <Button disabled={!url.trim() || (!token && !tokenSaved) || test.kind === "testing"} onClick={() => void run(() => testPersonGotify(person?.id ?? null, typed(edits.draft.gotify)))}>
                {test.kind === "testing" ? "Testing…" : "Test"}
              </Button>
              {test.kind === "ok" && <p className="settings-well">Sent. Check their phone.</p>}
              {test.kind === "failed" && <Wrong>{test.message}</Wrong>}
            </div>
          </>
        )}
        {remote && <TextField id="person-password" label="Remote access password" type="password" autoComplete="current-password" value={password} wrong={wrong("password")} onChange={(next) => {
              setPassword(next);
              setError(null);
            }} />}
        {error && !field && <Wrong>{error}</Wrong>}
      </div>
    </Question>
  );
}
