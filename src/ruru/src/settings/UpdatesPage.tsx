import { useState } from "react";
import { setAutoUpdate, setUpdateChannel, type AppInfo, type Settings, type UpdateChannel } from "../app/api";
import { checkForUpdate, UPDATE_CHANNELS, versionLabel, type AvailableUpdate } from "../app/updates";

interface UpdatesPageProps {
  info: AppInfo | null;
  channel: UpdateChannel;
  autoUpdate: boolean;
  onChannelSaved: (settings: Settings) => void;
  onAutoUpdateSaved: (settings: Settings) => void;
  onUpdate?: (update: AvailableUpdate | null) => void;
  onClose?: () => void;
  onInstalled?: () => void;
  remote?: boolean;
}

type Check =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "found"; update: AvailableUpdate }
  | { kind: "installing"; update: AvailableUpdate }
  | { kind: "failed"; message: string; update?: AvailableUpdate };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function UpdatesPage({ info, channel, autoUpdate, onChannelSaved, onAutoUpdateSaved, onUpdate, onClose, onInstalled, remote = false }: UpdatesPageProps) {
  const [Title, Section] = remote ? (["h1", "h2"] as const) : (["h3", "h4"] as const);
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
      setCheck({ kind: "failed", message: message(error), update });
    }
  };

  const hint = UPDATE_CHANNELS.find((choice) => choice.value === channel)?.hint;
  const offered = check.kind === "found" || check.kind === "installing" || (check.kind === "failed" && check.update) ? check.update : undefined;

  return (
    <div className="settings-body">
      <Title className="settings-title">Updates</Title>
      <div className="settings-content">
        <section className="settings-section" aria-labelledby="installed-version">
          <Section id="installed-version">{info ? versionLabel(info, channel) : "Ruru"}</Section>
          <div className="settings-test" aria-live="polite">
            {offered ? (
              <button type="button" className="primary" onClick={() => void install(offered)} disabled={busy}>
                {check.kind === "installing" ? "Installing…" : "Install and restart"}
              </button>
            ) : (
              <button type="button" onClick={() => void runCheck()} disabled={busy}>
                {check.kind === "checking" ? "Checking…" : "Check for updates"}
              </button>
            )}
            {check.kind === "current" && <p className="test-ok">Ruru is up to date.</p>}
            {offered && <p className="test-ok">Ruru {offered.version} is ready.</p>}
            {check.kind === "failed" && (
              <p className="test-failed" role="alert">
                {check.message}
              </p>
            )}
          </div>
        </section>
        <section className="settings-section" aria-labelledby="update-how">
          <Section id="update-how">How they arrive</Section>
          <div className="field">
            <label className="field-label" htmlFor="update-channel">
              Update channel
            </label>
            <select
              id="update-channel"
              aria-describedby="update-channel-hint"
              value={channel}
              disabled={busy}
              onChange={(event) => void changeChannel(event.target.value as UpdateChannel)}
            >
              {UPDATE_CHANNELS.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.title}
                </option>
              ))}
            </select>
            <span id="update-channel-hint" className="field-hint">
              {hint}
              {toStable && channel === "stable" && " If you’re ahead of Stable, you keep your version until a newer Stable release is out."}
            </span>
          </div>
          <div className="field-check">
            <input
              id="auto-update"
              type="checkbox"
              aria-describedby="auto-update-hint"
              checked={autoUpdate}
              disabled={busy}
              onChange={(event) => void changeAutoUpdate(event.target.checked)}
            />
            <label className="field-label" htmlFor="auto-update">
              Install updates automatically
            </label>
            <span id="auto-update-hint" className="field-hint">
              Checks at startup and every 6 hours, then installs the update and restarts without asking.
            </span>
          </div>
        </section>
      </div>
      <footer className="dialog-foot">
        <span className="dialog-foot-note">Changes save as you make them.</span>
        {!remote && (
          <button type="button" onClick={onClose}>
            Close
          </button>
        )}
      </footer>
    </div>
  );
}
