import { useState } from "react";
import { testSecurityHome, type HomeEntity, type HomeSettings, type SecurityAgent } from "../app/api";
import { tickLabel } from "./goneCamera";
import { found, homeInput, isAlarm, lacks, offered, tokenKept, type HomeDraft } from "./homeDraft";
import { CheckRow, FieldRow, Note, Row, SelectRow, Ticks } from "./rows";
import toggled from "./toggled";
import type { Problem } from "./securityDraft";
import { useConnectionTest } from "./useConnectionTest";

interface SecurityHomeProps {
  agent: SecurityAgent;
  saved: HomeSettings;
  home: HomeDraft;
  noAi: boolean;
  cameras: string[];
  onHome: (part: Partial<HomeDraft>) => void;
  problem: Problem | null;
}

export default function SecurityHome({ agent, saved, home, noAi, cameras, onHome, problem }: SecurityHomeProps) {
  const { test, run, reset } = useConnectionTest<HomeEntity[]>();
  const listed = test.kind === "ok" || test.kind === "testing" ? (test.value ?? []) : [];
  const [find, setFind] = useState("");
  const kept = tokenKept(home, saved);
  const ready = home.url.trim() !== "" && (home.token.trim() !== "" || kept);
  const { shown, more } = offered(listed, home.entities, find);
  const alarms = listed.filter(({ id }) => isAlarm(id));
  const choices = [...cameras, ...home.chosen.filter((name) => !cameras.includes(name))];

  const signIn = (part: Partial<HomeDraft>) => {
    onHome(part);
    reset();
    setFind("");
  };
  const wrong = (field: string) => (problem?.field === field ? problem.message : null);

  return (
    <>
      <p className="settings-fold-about">Lets the AI see what your sensors did, and has it check the cameras while your alarm is on. Ruru only reads what you choose here.</p>
      <FieldRow id="home-url" label="Home Assistant address" inputMode="url" value={home.url} placeholder="http://homeassistant.local:8123" wrong={wrong("home-url")} onChange={(url) => signIn({ url })} />
      <FieldRow
        id="home-token"
        label="Home Assistant token"
        hint="In Home Assistant, open your profile, then Security, and create a long-lived access token. Ruru only reads with it, and keeps it in a file only your desktop account can read."
        type="password"
        value={home.token}
        placeholder={kept ? "Saved" : ""}
        wrong={wrong("home-token")}
        onChange={(token) => signIn({ token })}
      />
      <CheckRow
        label="Connection"
        name="Test Home Assistant"
        button="Test"
        busy={test.kind === "testing" && "Testing…"}
        disabled={!ready}
        well={test.kind === "ok" && found(listed, home)}
        failed={test.kind === "failed" ? test.message : null}
        onRun={() => void run(() => testSecurityHome(homeInput(home)))}
      />
      {home.url.trim() !== "" && (
        <>
          <Ticks
            label="Sensors"
            hint="Doors, locks, beams and motion help the AI most. People are sent as home or away, never by name. Choose the sensors that can set off your alarm, so Ruru can say which one did."
            ticks={shown.map(({ id, name }) => ({ value: id, label: name, title: id }))}
            chosen={home.entities}
            onToggle={(id, on) => onHome({ entities: toggled(home.entities, id, on) })}
            before={
              listed.length > 0 ? (
                <input
                  className="text-field"
                  type="text"
                  aria-label="Find an entity"
                  placeholder="Find an entity"
                  value={find}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
                  }}
                  onChange={(event) => setFind(event.target.value)}
                />
              ) : (
                <p className="settings-ticks-hint">Choose Test to list your entities.</p>
              )
            }
            after={
              <>
                {listed.length > 0 && shown.length === 0 && <p className="settings-ticks-hint">Nothing found.</p>}
                {more > 0 && <p className="settings-ticks-hint">And {more} more. Type to find one.</p>}
              </>
            }
          />
          <SelectRow
            id="home-alarm"
            label="Alarm"
            hint="While it is on, the AI checks each alert about a person or vehicle, even with Incident analysis off, and more often. Threat detected turns on in Home Assistant when the AI confirms one while this or Incident analysis is on."
            value={home.alarm}
            options={[{ value: "", label: "None" }, ...(home.alarm && !alarms.some(({ id }) => id === home.alarm) ? [{ value: home.alarm, label: home.alarm }] : []), ...alarms.map(({ id, name }) => ({ value: id, label: name }))]}
            onChange={(alarm) => onHome({ alarm })}
          />
          {test.kind === "ok" && lacks(listed, home.alarm) && (
            <Row stacked>
              <Note warning>Home Assistant does not have this alarm, so Ruru does not notice when it is on. Choose your alarm again.</Note>
            </Row>
          )}
          {noAi && home.alarm !== "" && (
            <Row stacked>
              <Note warning>No AI is chosen, so nothing is checked and Threat detected is unavailable. Choose one under Looks while it happens.</Note>
            </Row>
          )}
          {home.alarm !== "" && (
            <Ticks
              id="home-every-camera"
              label="Alarm cameras"
              every={{ label: "All cameras", checked: home.everyCamera, onChange: (everyCamera) => onHome({ everyCamera }) }}
              ticks={choices.map((camera) => ({ value: camera, label: tickLabel(camera, agent.gone) }))}
              chosen={home.chosen}
              wrong={wrong("home-every-camera")}
              onToggle={(camera, on) => onHome({ chosen: toggled(home.chosen, camera, on) })}
            />
          )}
          <p className="settings-fold-about">
            {agent.home.checks} of {agent.home.checkLimit} alarm checks used in the last hour.
          </p>
        </>
      )}
    </>
  );
}
