import { useState } from "react";
import { saveFrigateUrl, testFrigate, type Settings } from "../app/api";
import type { FrigateStatus } from "../app/frigate";
import { CheckRow, FieldRow, Group } from "./rows";
import { message } from "./securityText";
import SettingsForm from "./SettingsForm";

interface FrigatePageProps {
  url: string | null;
  draft?: string | null;
  onDraft?: (url: string) => void;
  onSaved: (settings: Settings) => void;
  onClose?: () => void;
  onDiscard?: () => void;
  remote?: boolean;
}

type Test = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; status: FrigateStatus } | { kind: "failed"; message: string };

const cameras = (count: number) => (count === 1 ? "1 camera" : `${count} cameras`);

export default function FrigatePage({ url: saved, draft, onDraft, onSaved, onClose, onDiscard, remote = false }: FrigatePageProps) {
  const [url, setUrl] = useState(draft ?? saved ?? "");
  const [test, setTest] = useState<Test>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      setTest({ kind: "ok", status: await testFrigate(url) });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };

  const save = async () => {
    setSaving(true);
    setWrong(null);
    try {
      onSaved(await saveFrigateUrl(url));
      onClose?.();
    } catch (error) {
      setWrong(message(error));
      setSaving(false);
    }
  };

  return (
    <SettingsForm onSave={() => void save()} unsaved={url !== (saved ?? "")} saving={saving} disabled={!url.trim()} kept={!remote} remote={remote} onClose={onClose} onDiscard={onDiscard}>
      <Group>
        <FieldRow
          id="frigate-url"
          label="Frigate URL"
          hint="The address you open Frigate at, on its unauthenticated port (usually 5000)."
          size="wide"
          inputMode="url"
          value={url}
          placeholder="http://frigate.local:5000"
          data-autofocus={!remote || undefined}
          wrong={wrong}
          onChange={(next) => {
            setUrl(next);
            onDraft?.(next);
            setTest({ kind: "idle" });
            setWrong(null);
          }}
        />
        <CheckRow
          label="Connection"
          button="Test connection"
          busy={test.kind === "testing" && "Testing…"}
          disabled={!url.trim()}
          well={test.kind === "ok" && `Connected to Frigate ${test.status.version}, with ${cameras(test.status.cameraCount)}.`}
          failed={test.kind === "failed" ? test.message : null}
          onRun={() => void runTest()}
        />
      </Group>
    </SettingsForm>
  );
}
