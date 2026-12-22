import { useState, type FormEvent } from "react";
import { saveFrigateUrl, testFrigate, type Settings } from "../app/api";
import type { FrigateStatus } from "../app/frigate";

interface FrigatePageProps {
  /** The saved address, or null before there is one. */
  url: string | null;
  /** What was typed before moving to another page and back. */
  draft?: string | null;
  onDraft?: (url: string) => void;
  /** The address was saved; the wall uses the new one. */
  onSaved: (settings: Settings) => void;
  /** Closes Settings, in Ruru's window. */
  onClose?: () => void;
  /** The page is open in a browser, in the browser's design. */
  remote?: boolean;
}

type Test = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; status: FrigateStatus } | { kind: "failed"; message: string };

/** The error's message for the user. Commands reject with a string. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const cameras = (count: number) => (count === 1 ? "1 camera" : `${count} cameras`);

/** Settings › Frigate: the server whose cameras the wall shows. */
export default function FrigatePage({ url: saved, draft, onDraft, onSaved, onClose, remote = false }: FrigatePageProps) {
  const [url, setUrl] = useState(draft ?? saved ?? "");
  const [test, setTest] = useState<Test>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const Title = remote ? "h1" : "h3";

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      setTest({ kind: "ok", status: await testFrigate(url) });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      onSaved(await saveFrigateUrl(url));
      onClose?.();
    } catch (error) {
      setSaveError(message(error));
      setSaving(false);
    }
  };

  return (
    <form className="settings-body" onSubmit={save}>
      <Title className="settings-title">Frigate</Title>
      <div className="settings-content">
        <div className="field">
          <label className="field-label" htmlFor="frigate-url">
            Frigate URL
          </label>
          <input
            id="frigate-url"
            aria-describedby="frigate-url-hint"
            type="text"
            inputMode="url"
            value={url}
            placeholder="http://frigate.local:5000"
            autoComplete="off"
            spellCheck={false}
            data-autofocus
            onChange={(event) => {
              setUrl(event.target.value);
              onDraft?.(event.target.value);
              setTest({ kind: "idle" });
              setSaveError(null);
            }}
          />
          <span id="frigate-url-hint" className="field-hint">
            The address you open Frigate at, on its unauthenticated port (usually 5000).
          </span>
        </div>
        <div className="settings-test" aria-live="polite">
          <button type="button" onClick={runTest} disabled={!url.trim() || test.kind === "testing"}>
            {test.kind === "testing" ? "Testing…" : "Test connection"}
          </button>
          {test.kind === "ok" && (
            <p className="test-ok">
              Connected to Frigate {test.status.version}, with {cameras(test.status.cameraCount)}.
            </p>
          )}
          {test.kind === "failed" && (
            <p className="test-failed" role="alert">
              {test.message}
            </p>
          )}
        </div>
        {saveError && (
          <p className="test-failed" role="alert">
            {saveError}
          </p>
        )}
      </div>
      <footer className="dialog-foot">
        {!remote && (
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        )}
        <button type="submit" className="primary" disabled={!url.trim() || saving}>
          Save
        </button>
      </footer>
    </form>
  );
}
