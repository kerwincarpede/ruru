import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import {
  approveHostReboot,
  authoriseHostReboot,
  disableHostControls,
  enableHostControls,
  setHostReboot,
  hostControlsStatus,
  testHostControls,
  type HostControlsStatus,
} from "../app/api";
import PasswordDialog from "./PasswordDialog";
import { message } from "./securityText";

type Action = "test" | "enable" | "disable" | "toggle-reboot" | "authorise-reboot";

/** What a browser asks the password for. */
const CONFIRM: Record<Exclude<Action, "toggle-reboot">, { title: string; action: string; about?: string }> = {
  test: { title: "Test host controls", action: "Test" },
  enable: { title: "Turn on host controls", action: "Turn on and restart", about: "The wall closes and opens again, so the cameras are away for a moment. Without Keep me signed in, you sign in again." },
  disable: { title: "Turn off host controls", action: "Turn off", about: "Home Assistant loses the display, restart and reboot controls." },
  "authorise-reboot": { title: "Approve reboot", action: "Approve", about: "Lets Ruru’s account restart the computer whenever Home Assistant asks, from now on." },
};

interface HostControlsProps {
  mqttEnabled: boolean;
  /** It is a page of its own in a browser, which asks for the password before each change. */
  remote?: boolean;
  /** How they are doing was read again, or changed. Keep it the same function. */
  onStatus?: (status: HostControlsStatus) => void;
}

/** Sets up the independent Ubuntu service, signed in with Ruru’s Home Assistant account or its own. */
export default function HostControls({ mqttEnabled, remote = false, onStatus }: HostControlsProps) {
  const [confirming, setConfirming] = useState<Action>();
  const [restarting, setRestarting] = useState(false);
  const [status, showStatus] = useState<HostControlsStatus>();
  const setStatus = useCallback(
    (next: HostControlsStatus) => {
      showStatus(next);
      onStatus?.(next);
    },
    [onStatus],
  );
  const [setup, setSetup] = useState(false);
  const [shared, setShared] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<Action>();
  const [error, setError] = useState<string>();
  const [tested, setTested] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await hostControlsStatus();
        if (active) setStatus(next);
      } catch {
        // A later refresh can recover from a transient failure.
      }
    };
    if (busy === undefined) void refresh();
    const interval = window.setInterval(() => {
      if (busy === undefined) void refresh();
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [busy, setStatus]);

  const available = status && (status.supported || status.enabled || status.cleanupPending);
  if (!status || !available) {
    if (!remote) return null;
    return (
      <section className="settings-body" aria-labelledby="host-controls-title">
        <h1 id="host-controls-title" className="settings-title">
          Host controls
        </h1>
        <div className="settings-content">{status && <p className="field-hint">Host controls need Ruru’s Ubuntu .deb and a GNOME Wayland desktop.</p>}</div>
      </section>
    );
  }

  const ready = busy === undefined && (shared || (username.trim() !== "" && password !== ""));

  /** Does `action`. A browser sends the passwords typed for it. */
  const run = async (action: Action, confirmed?: string, administratorPassword = "") => {
    setBusy(action);
    setError(undefined);
    setTested(false);
    const credentials = shared ? { shared, username: "", password: "" } : { shared, username, password };
    try {
      switch (action) {
        case "test":
          await testHostControls(credentials, confirmed);
          setTested(true);
          break;
        case "enable":
          await enableHostControls(credentials, consent, confirmed);
          setPassword("");
          setRestarting(true);
          break;
        case "toggle-reboot":
          setStatus(await setHostReboot(!status.rebootEnabled, confirmed));
          break;
        case "authorise-reboot":
          setStatus(await (confirmed === undefined ? authoriseHostReboot() : approveHostReboot(administratorPassword, confirmed)));
          break;
        case "disable": {
          const next = await disableHostControls(confirmed);
          setStatus(next);
          setError(next.message ?? undefined);
          setSetup(false);
          setConsent(false);
          setRestarting(false);
          break;
        }
      }
    } finally {
      setBusy(undefined);
    }
  };
  const perform = async (action: Action) => {
    if (remote) return setConfirming(action);
    try {
      await run(action);
    } catch (failure) {
      setError(message(failure));
    }
  };

  // These fields sit inside the Home Assistant page's form, whose Enter saves the
  // broker and closes Settings. Enter here tests the host controls account instead.
  const testOnEnter = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (ready) void perform("test");
  };

  const controls = (
    <>
      {remote && restarting && !status.connected && (
        <p className="security-state" role="status">
          Ruru is restarting. This can take a minute.
        </p>
      )}
      {status.enabled ? (
        <>
          <div className="settings-test">
            <button type="button" disabled={busy !== undefined} onClick={() => void perform("disable")}>
              Disable host controls
            </button>
            <p role="status">{status.connected ? "Host controls connected" : "Host controls disconnected"}</p>
          </div>
          <div className="field-check">
            <input
              id="host-controls-reboot"
              type="checkbox"
              aria-describedby="host-controls-reboot-hint"
              checked={status.rebootEnabled}
              disabled={busy !== undefined}
              onChange={() => void perform("toggle-reboot")}
            />
            <label className="field-label" htmlFor="host-controls-reboot">
              Enable host reboot
            </label>
            <span id="host-controls-reboot-hint" className="field-hint">
              {status.rebootEnabled && status.rebootMessage
                ? status.rebootMessage
                : "Adds a Reboot host button to Home Assistant that requests a normal Ubuntu reboot."}
            </span>
          </div>
          {status.rebootEnabled && (
            <div className="settings-test">
              {status.rebootCanAuthorise && (
                <button type="button" disabled={busy !== undefined} onClick={() => void perform("authorise-reboot")}>
                  {remote ? "Approve reboot" : busy === "authorise-reboot" ? "Waiting for approval…" : "Authorise host reboot"}
                </button>
              )}
              <p role="status">{status.rebootAvailable ? "Host reboot enabled" : "Host reboot unavailable"}</p>
            </div>
          )}
        </>
      ) : status.cleanupPending ? (
        <div className="settings-test">
          <button type="button" disabled={busy !== undefined} onClick={() => void perform("disable")}>
            Retry broker cleanup
          </button>
          <p role="status">Host controls are off. Home Assistant cleanup is pending.</p>
        </div>
      ) : (
        <>
          <span className="field-hint">
            Control the display and see or change Ruru’s running state in Home Assistant even when the wall is closed.
          </span>
          <div className="settings-test">
            <button type="button" disabled={!mqttEnabled || setup} onClick={() => setSetup(true)}>
              Enable host controls
            </button>
          </div>
          {!mqttEnabled && <span className="field-hint">Save the Home Assistant connection to enable host controls.</span>}
        </>
      )}
      {setup && !status.enabled && !status.cleanupPending && (
        <>
          <div className="field-check">
            <input
              id="host-controls-shared"
              type="checkbox"
              aria-describedby="host-controls-shared-hint"
              checked={shared}
              disabled={busy !== undefined}
              onChange={(event) => {
                setShared(event.target.checked);
                setTested(false);
              }}
            />
            <label className="field-label" htmlFor="host-controls-shared">
              Use Ruru’s Home Assistant account
            </label>
            <span id="host-controls-shared-hint" className="field-hint">
              {shared
                ? `The host agent signs in with the saved account${remote ? "" : " above"}. Ruru copies its password to a file readable only by your desktop account, so the agent can connect while the wall is closed.`
                : "Enter another MQTT account on the saved broker. Ruru stores it in a file readable only by your desktop account."}
            </span>
          </div>
          {!shared && (
            <div className="field-row" onKeyDown={testOnEnter}>
              <div className="field field-grow">
                <label className="field-label" htmlFor="host-controls-username">
                  Host controls MQTT username
                </label>
                <input
                  id="host-controls-username"
                  type="text"
                  value={username}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy !== undefined}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    setTested(false);
                  }}
                />
              </div>
              <div className="field field-grow">
                <label className="field-label" htmlFor="host-controls-password">
                  Host controls MQTT password
                </label>
                <input
                  id="host-controls-password"
                  type="password"
                  value={password}
                  autoComplete="off"
                  disabled={busy !== undefined}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setTested(false);
                  }}
                />
              </div>
            </div>
          )}
          <div className="field-check">
            <input
              id="host-controls-consent"
              type="checkbox"
              aria-describedby="host-controls-consent-hint"
              checked={consent}
              disabled={busy !== undefined}
              onChange={(event) => setConsent(event.target.checked)}
            />
            <label className="field-label" htmlFor="host-controls-consent">
              Let Ruru manage its user service
            </label>
            <span id="host-controls-consent-hint" className="field-hint">
              Ruru replaces any duplicate GNOME autostart entries. The wall restarts now and starts at each graphical sign-in.
            </span>
          </div>
          <div className="settings-test">
            <button type="button" disabled={!ready} onClick={() => void perform("test")}>
              {busy === "test" ? "Testing…" : "Test host controls connection"}
            </button>
            <button type="button" disabled={!ready || !consent} onClick={() => void perform("enable")}>
              {busy === "enable" ? "Enabling…" : "Enable and restart Ruru"}
            </button>
            {tested && (
              <p className="test-ok" role="status">
                {shared ? "Connected with Ruru’s Home Assistant account." : "Connected with the host controls account."}
              </p>
            )}
          </div>
        </>
      )}
      {(error || status.message) && (
        <p className="test-failed" role="alert">
          {error ?? status.message}
        </p>
      )}
    </>
  );
  if (!remote) {
    return (
      <section className="settings-section" aria-labelledby="host-controls-title">
        <h4 id="host-controls-title">Host controls</h4>
        {controls}
      </section>
    );
  }
  const turn = status.rebootEnabled ? "Turn off" : "Turn on";
  const asked = confirming === "toggle-reboot" ? { title: `${turn} host reboot`, action: turn, about: undefined } : confirming && CONFIRM[confirming];
  return (
    <section className="settings-body" aria-labelledby="host-controls-title">
      <h1 id="host-controls-title" className="settings-title">
        Host controls
      </h1>
      <div className="settings-content">{controls}</div>
      {confirming && asked && (
        <PasswordDialog
          title={asked.title}
          action={asked.action}
          administrator={confirming === "authorise-reboot"}
          onConfirm={(confirmed, administratorPassword) => run(confirming, confirmed, administratorPassword)}
          onClose={() => setConfirming(undefined)}
        >
          {asked.about && <p>{asked.about}</p>}
        </PasswordDialog>
      )}
    </section>
  );
}
