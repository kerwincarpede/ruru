import { useEffect, useRef, useState } from "react";
import { getSettings, saveMqtt, testMqtt, type MqttInput, type MqttSettings, type Settings } from "../app/api";
import { same, useEdits, type Edits } from "./edits";
import { CheckRow, FieldRow, Group, SwitchRow } from "./rows";
import { message } from "./securityText";
import SettingsForm from "./SettingsForm";
import { useConnectionTest } from "./useConnectionTest";

interface HomeAssistantPageProps {
  mqtt: MqttSettings;
  onSaved: (settings: Settings) => void;
  onClose?: () => void;
  onDiscard?: () => void;
  remote?: boolean;
}

const PLAIN_PORT = 1883;
const TLS_PORT = 8883;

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

interface Broker {
  host: string;
  port: string;
  tls: boolean;
  username: string;
  password: string;
}

interface Draft {
  enabled: boolean;
  broker: Broker;
  discoveryPrefix: string;
  frigatePrefix: string;
}

const draftOf = ({ enabled, host, port, tls, username, discoveryPrefix, frigatePrefix }: MqttSettings): Draft => ({
  enabled,
  broker: { host, port: String(port), tls, username, password: "" },
  discoveryPrefix,
  frigatePrefix,
});

const PASSWORD_AGAIN: Problem = { field: "mqtt-password", message: "Enter the password again. The broker was changed somewhere else in the meantime." };

function otherPassword({ draft: { broker }, from }: Edits<Draft>, saved: MqttSettings): boolean {
  return !broker.password && broker.username.trim() !== "" && saved.passwordStorage !== "none" && !same(from.broker, draftOf(saved).broker);
}

function parsePort(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const port = Number(text.trim());
  return port >= 1 && port <= 65535 ? port : null;
}

export default function HomeAssistantPage({ mqtt, onSaved, onClose, onDiscard, remote = false }: HomeAssistantPageProps) {
  const edits = useEdits(draftOf(mqtt));
  const { enabled, broker, discoveryPrefix, frigatePrefix } = edits.draft;
  const { host, port, tls, username, password } = broker;
  const { test, run, reset } = useConnectionTest<string>();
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

  const change = (next: Partial<Draft>) => {
    edits.change(next);
    reset();
    setProblem(null);
  };
  const changeBroker = (next: Partial<Broker>) => change({ broker: { ...broker, ...next } });
  const input = ({ broker, ...rest }: Draft): MqttInput | null => {
    const number = parsePort(broker.port);
    return number === null ? null : { ...rest, host: broker.host, port: number, tls: broker.tls, username: broker.username };
  };
  const wrong = (field: string) => (problem?.field === field ? problem.message : null);

  const runTest = async () => {
    const value = input(edits.draft);
    if (!value) return setProblem(BAD_PORT);
    if (otherPassword(edits, mqtt)) return setProblem(PASSWORD_AGAIN);
    await run(async () => {
      await testMqtt(value, password || null);
      return `${value.host.trim()}:${value.port}`;
    });
  };

  const save = async () => {
    if (!input(edits.draft)) return setProblem(BAD_PORT);
    setSaving(true);
    setProblem(null);
    try {
      const { mqtt: newest } = await getSettings();
      const now = edits.onto(draftOf(newest));
      const value = input(now.draft);
      if (value && !otherPassword(now, newest)) {
        onSaved(await saveMqtt(value, now.draft.broker.password || null));
        return onClose?.();
      }
      setProblem(value ? PASSWORD_AGAIN : BAD_PORT);
    } catch (error) {
      setProblem(problemFrom(message(error)));
    }
    setSaving(false);
  };

  const changeTls = (next: boolean) => {
    const usual = parsePort(port) === (next ? PLAIN_PORT : TLS_PORT);
    changeBroker({ tls: next, port: usual ? String(next ? TLS_PORT : PLAIN_PORT) : port });
  };

  return (
    <SettingsForm
      form={form}
      onSave={() => void save()}
      unsaved={!same(edits.draft, draftOf(mqtt))}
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
          onChange={(next) => change({ enabled: next })}
        />
      </Group>
      <Group title="MQTT broker">
        <FieldRow id="mqtt-host" label="Broker" value={host} placeholder="homeassistant.local" inputMode="url" wrong={wrong("mqtt-host")} onChange={(next) => changeBroker({ host: next })} />
        <FieldRow id="mqtt-port" label="Port" size="short" inputMode="numeric" value={port} wrong={wrong("mqtt-port")} onChange={(next) => changeBroker({ port: next })} />
        <SwitchRow id="mqtt-tls" label="Use TLS" checked={tls} onChange={changeTls} />
        <FieldRow id="mqtt-username" label="Username" value={username} onChange={(next) => changeBroker({ username: next })} />
        <FieldRow id="mqtt-password" label="Password" hint={storage} type="password" value={password} placeholder={saved ? "Saved" : ""} wrong={wrong("mqtt-password")} onChange={(next) => changeBroker({ password: next })} />
        <div ref={result}>
          <CheckRow
            label="Connection"
            button="Test connection"
            busy={test.kind === "testing" && "Testing…"}
            disabled={!host.trim()}
            well={test.kind === "ok" && `Connected to the broker at ${test.value}.`}
            failed={test.kind === "failed" ? test.message : null}
            onRun={() => void runTest()}
          />
        </div>
      </Group>
      <Group title="MQTT topics" about="Change these only if Home Assistant or Frigate uses others.">
        <FieldRow id="mqtt-discovery" label="Discovery prefix" value={discoveryPrefix} wrong={wrong("mqtt-discovery")} onChange={(next) => change({ discoveryPrefix: next })} />
        <FieldRow id="mqtt-frigate" label="Frigate prefix" value={frigatePrefix} wrong={wrong("mqtt-frigate")} onChange={(next) => change({ frigatePrefix: next })} />
      </Group>
    </SettingsForm>
  );
}
