import { useEffect, useRef, useState } from "react";
import { saveMqtt, testMqtt, type MqttInput, type MqttSettings, type Settings } from "../app/api";
import { CheckRow, FieldRow, Group, SwitchRow } from "./rows";
import { message } from "./securityText";
import SettingsForm from "./SettingsForm";

interface HomeAssistantPageProps {
  mqtt: MqttSettings;
  onSaved: (settings: Settings) => void;
  onClose?: () => void;
  onDiscard?: () => void;
  remote?: boolean;
}

const PLAIN_PORT = 1883;
const TLS_PORT = 8883;

type Test = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; address: string } | { kind: "failed"; message: string };

interface Problem {
  field: string | null;
  message: string;
}

const SIGNS: [RegExp, string][] = [
  [/broker's host name/i, "mqtt-host"],
  [/enter a port/i, "mqtt-port"],
  [/password again|password is too long/i, "mqtt-password"],
  [/discovery prefix/i, "mqtt-discovery"],
  [/frigate prefix/i, "mqtt-frigate"],
];

const problemFrom = (text: string): Problem => ({ field: SIGNS.find(([sign]) => sign.test(text))?.[1] ?? null, message: text });

const BAD_PORT: Problem = { field: "mqtt-port", message: "Enter a port from 1 to 65535." };

function parsePort(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const port = Number(text.trim());
  return port >= 1 && port <= 65535 ? port : null;
}

export default function HomeAssistantPage({ mqtt, onSaved, onClose, onDiscard, remote = false }: HomeAssistantPageProps) {
  const [enabled, setEnabled] = useState(mqtt.enabled);
  const [host, setHost] = useState(mqtt.host);
  const [port, setPort] = useState(String(mqtt.port));
  const [tls, setTls] = useState(mqtt.tls);
  const [username, setUsername] = useState(mqtt.username);
  const [password, setPassword] = useState<string | null>(null);
  const [discoveryPrefix, setDiscoveryPrefix] = useState(mqtt.discoveryPrefix);
  const [frigatePrefix, setFrigatePrefix] = useState(mqtt.frigatePrefix);
  const [test, setTest] = useState<Test>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const keychain = remote ? "the keychain on Ruru’s computer" : "this computer’s keychain";
  const saved = mqtt.passwordStorage !== "none" && !password;
  const storage = {
    file: `${remote ? "Ruru’s" : "This"} computer has no keychain Ruru can use, so the password is kept in Ruru’s settings file.`,
    keychain: `The password is kept in ${keychain}.`,
    none: `Ruru keeps the password in ${keychain} if it has one, or else in Ruru’s settings file.`,
  }[mqtt.passwordStorage];

  const result = useRef<HTMLDivElement>(null);
  const shown = test.kind === "ok" || test.kind === "failed";
  useEffect(() => {
    if (shown) result.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown, test]);
  useEffect(() => {
    if (problem?.field) form.current?.querySelector<HTMLElement>(`#${problem.field}`)?.focus();
  }, [problem]);

  const unsaved =
    enabled !== mqtt.enabled ||
    host !== mqtt.host ||
    port !== String(mqtt.port) ||
    tls !== mqtt.tls ||
    username !== mqtt.username ||
    Boolean(password) ||
    discoveryPrefix !== mqtt.discoveryPrefix ||
    frigatePrefix !== mqtt.frigatePrefix;
  const changing =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setTest({ kind: "idle" });
      setProblem(null);
    };
  const input = (): MqttInput | null => {
    const number = parsePort(port);
    return number === null ? null : { enabled, host, port: number, tls, username, discoveryPrefix, frigatePrefix };
  };
  const wrong = (field: string) => (problem?.field === field ? problem.message : null);

  const runTest = async () => {
    const value = input();
    if (!value) return setProblem(BAD_PORT);
    setTest({ kind: "testing" });
    try {
      await testMqtt(value, password || null);
      setTest({ kind: "ok", address: `${value.host.trim()}:${value.port}` });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };

  const save = async () => {
    const value = input();
    if (!value) return setProblem(BAD_PORT);
    setSaving(true);
    setProblem(null);
    try {
      onSaved(await saveMqtt(value, password || null));
      onClose?.();
    } catch (error) {
      setProblem(problemFrom(message(error)));
      setSaving(false);
    }
  };

  const changeTls = changing((next: boolean) => {
    setTls(next);
    if (parsePort(port) === (next ? PLAIN_PORT : TLS_PORT)) setPort(String(next ? TLS_PORT : PLAIN_PORT));
  });

  return (
    <SettingsForm
      form={form}
      onSave={() => void save()}
      unsaved={unsaved}
      error={problem && !problem.field ? problem.message : null}
      saving={saving}
      disabled={enabled && !host.trim()}
      remote={remote}
      onClose={onClose}
      onDiscard={onDiscard}
    >
      <Group>
        <SwitchRow
          id="mqtt-enabled"
          label="Connect to Home Assistant"
          hint="Ruru shows up in Home Assistant as a device, through the MQTT broker that Home Assistant uses."
          checked={enabled}
          onChange={changing(setEnabled)}
        />
      </Group>
      <Group title="MQTT broker">
        <FieldRow id="mqtt-host" label="Broker" value={host} placeholder="homeassistant.local" inputMode="url" wrong={wrong("mqtt-host")} onChange={changing(setHost)} />
        <FieldRow id="mqtt-port" label="Port" size="short" inputMode="numeric" value={port} wrong={wrong("mqtt-port")} onChange={changing(setPort)} />
        <SwitchRow id="mqtt-tls" label="Use TLS" checked={tls} onChange={changeTls} />
        <FieldRow id="mqtt-username" label="Username" value={username} onChange={changing(setUsername)} />
        <FieldRow id="mqtt-password" label="Password" hint={storage} type="password" value={password ?? ""} placeholder={saved ? "Saved" : ""} wrong={wrong("mqtt-password")} onChange={changing(setPassword)} />
        <div ref={result}>
          <CheckRow
            label="Connection"
            button="Test connection"
            busy={test.kind === "testing" && "Testing…"}
            disabled={!host.trim()}
            well={test.kind === "ok" && `Connected to the broker at ${test.address}.`}
            failed={test.kind === "failed" ? test.message : null}
            onRun={() => void runTest()}
          />
        </div>
      </Group>
      <Group title="MQTT topics" about="Change these only if Home Assistant or Frigate uses others.">
        <FieldRow id="mqtt-discovery" label="Discovery prefix" value={discoveryPrefix} wrong={wrong("mqtt-discovery")} onChange={changing(setDiscoveryPrefix)} />
        <FieldRow id="mqtt-frigate" label="Frigate prefix" value={frigatePrefix} wrong={wrong("mqtt-frigate")} onChange={changing(setFrigatePrefix)} />
      </Group>
    </SettingsForm>
  );
}
