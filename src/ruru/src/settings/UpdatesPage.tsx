import { useState } from "react";
import { setAutoUpdate, setUpdateChannel, type AppInfo, type Settings, type UpdateChannel } from "../app/api";
import { checkForUpdate, UPDATE_CHANNELS, updateNeedsRecheck, versionLabel, type AvailableUpdate } from "../app/updates";
import { CheckRow, Group, SelectRow, SwitchRow } from "./rows";
import { message } from "./securityText";

interface UpdatesPageProps {
  info: AppInfo | null;
  channel: UpdateChannel;
  autoUpdate: boolean;
  onChannelSaved: (settings: Settings) => void;
  onAutoUpdateSaved: (settings: Settings) => void;
  onUpdate?: (update: AvailableUpdate | null) => void;
  onInstalled?: () => void;
}

type Check =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "found"; update: AvailableUpdate }
  | { kind: "installing"; update: AvailableUpdate }
  | { kind: "failed"; message: string; update?: AvailableUpdate };

export default function UpdatesPage({ info, channel, autoUpdate, onChannelSaved, onAutoUpdateSaved, onUpdate, onInstalled }: UpdatesPageProps) {
  const [check, setCheck] = useState<Check>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [toStable, setToStable] = useState(false);
  const busy = saving || check.kind === "checking" || check.kind === "installing";

  const runCheck = async () => {
    setCheck({ kind: "checking" });
    try {
      const update = await checkForUpdate();
      onUpdate?.(update);
      setCheck(update ? { kind: "found", update } : { kind: "current" });
    } catch (error) {
      onUpdate?.(null);
      setCheck({ kind: "failed", message: message(error) });
    }
  };

  const changeChannel = async (next: UpdateChannel) => {
    setSaving(true);
    setCheck({ kind: "idle" });
    onUpdate?.(null);
    try {
      onChannelSaved(await setUpdateChannel(next));
      setToStable(next === "stable");
    } catch (error) {
      setCheck({ kind: "failed", message: message(error) });
      setSaving(false);
      return;
    }
    setSaving(false);
    await runCheck();
  };

  const changeAutoUpdate = async (enabled: boolean) => {
    setSaving(true);
    try {
      onAutoUpdateSaved(await setAutoUpdate(enabled));
      if (enabled) {
        onUpdate?.(null);
        setCheck({ kind: "idle" });
      }
    } catch (error) {
      setCheck({ kind: "failed", message: message(error) });
    }
    setSaving(false);
  };

  const install = async (update: AvailableUpdate) => {
    setCheck({ kind: "installing", update });
    try {
      await update.install();
      onInstalled?.();
      onUpdate?.(null);
      setCheck({ kind: "idle" });
    } catch (error) {
      const text = message(error);
      const gone = updateNeedsRecheck(text);
      if (gone) onUpdate?.(null);
      setCheck({ kind: "failed", message: text, update: gone ? undefined : update });
    }
  };

  const hint = UPDATE_CHANNELS.find((choice) => choice.value === channel)?.hint;
  const offered = check.kind === "found" || check.kind === "installing" || (check.kind === "failed" && check.update) ? check.update : undefined;

  return (
    <div className="settings-pane">
      <div className="settings-groups">
        <Group>
          <CheckRow
            label={info ? versionLabel(info, channel) : "Ruru"}
            button={offered ? "Install and restart" : "Check for updates"}
            main={offered !== undefined}
            busy={check.kind === "installing" ? "Installing…" : check.kind === "checking" && "Checking…"}
            disabled={busy}
            well={check.kind === "current" ? "Ruru is up to date." : offered && `Ruru ${offered.version} is ready.`}
            failed={check.kind === "failed" ? check.message : null}
            onRun={() => void (offered ? install(offered) : runCheck())}
          />
        </Group>
        <Group title="How they arrive" about="Changes save as you make them.">
          <SelectRow
            id="update-channel"
            label="Update channel"
            hint={
              <>
                {hint}
                {toStable && channel === "stable" && " If you’re ahead of Stable, you keep your version until a newer Stable release is out."}
              </>
            }
            value={channel}
            options={UPDATE_CHANNELS.map(({ value, title }) => ({ value, label: title }))}
            disabled={busy}
            onChange={(next) => void changeChannel(next)}
          />
          <SwitchRow
            id="auto-update"
            label="Install updates automatically"
            hint="Checks at startup and every 6 hours, then installs the update and restarts without asking."
            checked={autoUpdate}
            disabled={busy}
            onChange={(enabled) => void changeAutoUpdate(enabled)}
          />
        </Group>
      </div>
    </div>
  );
}
