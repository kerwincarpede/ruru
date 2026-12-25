import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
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
import Button from "../ui/Button";
import PasswordDialog from "./PasswordDialog";
import { CheckRow, FieldRow, Group, Note, Row, Standing, SwitchRow, Wrong } from "./rows";
import { message } from "./securityText";

type Action = "test" | "enable" | "disable" | "toggle-reboot" | "authorise-reboot";

interface HostControlsProps {
  mqttEnabled: boolean;
  remote?: boolean;
  onStatus?: (status: HostControlsStatus) => void;
}

export default function HostControls({ mqttEnabled, remote = false, onStatus }: HostControlsProps) {
  const [approving, setApproving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [status, showStatus] = useState<HostControlsStatus>();
  const [loadError, setLoadError] = useState<string>();
  const statusCallback = useRef(onStatus);
  useEffect(() => {
    statusCallback.current = onStatus;
  });
  const setStatus = useCallback((next: HostControlsStatus) => {
    setLoadError(undefined);
    showStatus(next);
    if (next.connected) setRestarting(false);
    statusCallback.current?.(next);
  }, []);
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
      } catch (failure) {
        if (active) setLoadError(message(failure));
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

  if (!status || !(status.supported || status.enabled || status.cleanupPending)) {
    return (
      <div className="settings-pane">
        <div className="settings-groups">
          {loadError ? <Wrong>{loadError}</Wrong> : <Note>{status ? "Host controls need Ruru’s Ubuntu .deb and a GNOME Wayland desktop." : "Loading…"}</Note>}
        </div>
      </div>
    );
  }

  const ready = busy === undefined && (shared || (username.trim() !== "" && password !== ""));

  const run = async (action: Action) => {
    setBusy(action);
    setError(undefined);
    setTested(false);
    const credentials = shared ? { shared, username: "", password: "" } : { shared, username, password };
    try {
      switch (action) {
        case "test":
          await testHostControls(credentials);
          setTested(true);
          break;
        case "enable":
          await enableHostControls(credentials, consent);
          setPassword("");
          setSetup(false);
          setConsent(false);
          setRestarting(true);
          break;
        case "toggle-reboot":
          setStatus(await setHostReboot(!status.rebootEnabled));
          break;
        case "authorise-reboot":
          setStatus(await authoriseHostReboot());
          break;
        case "disable": {
          const next = await disableHostControls();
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
    if (remote && action === "authorise-reboot") return setApproving(true);
    try {
      await run(action);
    } catch (failure) {
      setError(message(failure));
    }
  };

  const testOnEnter = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (ready) void perform("test");
  };
  const typing = (set: (value: string) => void) => (value: string) => {
    set(value);
    setTested(false);
  };
  const working = busy !== undefined;
  const problem = error ?? loadError ?? status.message;

  return (
    <div className="settings-pane">
      <div className="settings-groups">
        {(problem || (restarting && !status.connected)) && (
          <div className="settings-notices">
            {restarting && !status.connected && <Standing mood="off">Ruru is restarting. This can take a minute.</Standing>}
            {problem && <Wrong>{problem}</Wrong>}
          </div>
        )}
        {status.enabled ? (
          <>
            <Group>
              <Row>
                <div className="settings-row-about">
                  <Standing mood={status.connected ? "well" : "bad"}>{status.connected ? "Host controls connected" : "Host controls disconnected"}</Standing>
                  <span>Home Assistant can control the display and Ruru, even while the wall is closed.</span>
                </div>
              </Row>
              <SwitchRow
                id="host-controls-reboot"
                label="Enable host reboot"
                hint={status.rebootEnabled && status.rebootMessage ? status.rebootMessage : "Adds a Reboot host button to Home Assistant that requests a normal Ubuntu reboot."}
                checked={status.rebootEnabled}
                disabled={working}
                onChange={() => void perform("toggle-reboot")}
              />
              {status.rebootEnabled && (
                <Row>
                  <div className="settings-row-about">
                    <Standing mood={status.rebootAvailable ? "well" : "off"}>{status.rebootAvailable ? "Host reboot enabled" : "Host reboot unavailable"}</Standing>
                  </div>
                  {status.rebootCanAuthorise && (
                    <Button disabled={working} onClick={() => void perform("authorise-reboot")}>
                      {remote ? "Approve reboot" : busy === "authorise-reboot" ? "Waiting for approval…" : "Authorise host reboot"}
                    </Button>
                  )}
                </Row>
              )}
            </Group>
            <div className="settings-group">
              <Button disabled={working} onClick={() => void perform("disable")}>
                Disable host controls
              </Button>
            </div>
          </>
        ) : status.cleanupPending ? (
          <Group>
            <Row>
              <div className="settings-row-about">
                <Standing mood="off">Host controls are off. Home Assistant cleanup is pending.</Standing>
              </div>
              <Button disabled={working} onClick={() => void perform("disable")}>
                Retry broker cleanup
              </Button>
            </Row>
          </Group>
        ) : (
          <Group about={!mqttEnabled && "Save the Home Assistant connection to enable host controls."}>
            <Row>
              <div className="settings-row-about">
                <b>Host controls</b>
                <span>Control the display and see or change Ruru’s running state in Home Assistant even when the wall is closed.</span>
              </div>
              {!setup && (
                <Button disabled={!mqttEnabled || restarting} onClick={() => setSetup(true)}>
                  Enable host controls
                </Button>
              )}
            </Row>
          </Group>
        )}
        {setup && !status.enabled && !status.cleanupPending && (
          <>
            <Group>
              <SwitchRow
                id="host-controls-shared"
                label="Use Ruru’s Home Assistant account"
                hint={
                  shared
                    ? "The host agent signs in with the saved account. Ruru copies its password to a file readable only by your desktop account, so the agent can connect while the wall is closed."
                    : "Enter another MQTT account on the saved broker. Ruru stores it in a file readable only by your desktop account."
                }
                checked={shared}
                disabled={working}
                onChange={(next) => {
                  setShared(next);
                  setTested(false);
                }}
              />
              {!shared && (
                <div onKeyDown={testOnEnter}>
                  <FieldRow id="host-controls-username" label="Host controls MQTT username" value={username} disabled={working} onChange={typing(setUsername)} />
                  <FieldRow id="host-controls-password" label="Host controls MQTT password" type="password" value={password} disabled={working} onChange={typing(setPassword)} />
                </div>
              )}
              <CheckRow
                label="Connection"
                button="Test host controls connection"
                busy={busy === "test" && "Testing…"}
                disabled={!ready}
                well={tested && (shared ? "Connected with Ruru’s Home Assistant account." : "Connected with the host controls account.")}
                onRun={() => void perform("test")}
              />
              <SwitchRow
                id="host-controls-consent"
                label="Let Ruru manage its user service"
                hint="Ruru replaces any duplicate GNOME autostart entries. The wall restarts now and starts at each graphical sign-in."
                checked={consent}
                disabled={working}
                onChange={setConsent}
              />
            </Group>
            <div className="settings-group">
              <Button kind="main" disabled={!ready || !consent} onClick={() => void perform("enable")}>
                {busy === "enable" ? "Enabling…" : "Enable and restart Ruru"}
              </Button>
            </div>
          </>
        )}
      </div>
      {approving && (
        <PasswordDialog
          title="Approve reboot"
          action="Approve"
          administrator
          onConfirm={async (password, administratorPassword) => setStatus(await approveHostReboot(administratorPassword, password))}
          onClose={() => setApproving(false)}
        >
          Lets Ruru’s account restart the computer whenever Home Assistant asks, from now on.
        </PasswordDialog>
      )}
    </div>
  );
}
