import { useState } from "react";
import { testSecurityHome, type HomeEntity, type HomeSettings, type SecurityAgent } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { homeInput, isAlarm, offered, tokenKept, type HomeDraft } from "./homeDraft";
import { message, type Test } from "./securityText";

interface SecurityHomeProps {
  agent: SecurityAgent;
  saved: HomeSettings;
  home: HomeDraft;
  noAi: boolean;
  cameras: string[];
  onHome: (part: Partial<HomeDraft>) => void;
  remote?: boolean;
}

export default function SecurityHome({ agent, saved, home, noAi, cameras, onHome, remote = false }: SecurityHomeProps) {
  const Title = remote ? "h3" : "h5";
  const [test, setTest] = useState<Test>({ kind: "idle" });
  const [listed, setListed] = useState<HomeEntity[]>([]);
  const [find, setFind] = useState("");
  const kept = tokenKept(home, saved);
  const ready = home.url.trim() !== "" && (home.token.trim() !== "" || kept);
  const { shown, more } = offered(listed, home.entities, find);
  const alarms = listed.filter(({ id }) => isAlarm(id));
  const choices = [...cameras, ...home.chosen.filter((name) => !cameras.includes(name))];

  const signIn = (part: Partial<HomeDraft>) => {
    onHome(part);
    setTest({ kind: "idle" });
  };
  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      setListed(await testSecurityHome(homeInput(home)));
      setTest({ kind: "ok" });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };
  const toggle = (list: string[], item: string, on: boolean) => (on ? [...list, item] : list.filter((other) => other !== item));

  return (
    <>
      <p className="field-hint">Lets the AI see what your sensors did, and has it check the cameras while your alarm is on. Ruru only reads what you choose here.</p>
      <div className="field-row">
        <div className="field field-grow">
          <label className="field-label" htmlFor="home-url">
            Home Assistant address
          </label>
          <input
            id="home-url"
            type="text"
            inputMode="url"
            value={home.url}
            placeholder="http://homeassistant.local:8123"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => signIn({ url: event.target.value })}
          />
        </div>
        <div className="field field-grow">
          <label className="field-label" htmlFor="home-token">
            Home Assistant token
          </label>
          <input
            id="home-token"
            type="password"
            aria-describedby="home-token-hint"
            value={home.token}
            placeholder={kept ? "Saved" : ""}
            autoComplete="off"
            onChange={(event) => signIn({ token: event.target.value })}
          />
        </div>
      </div>
      <span id="home-token-hint" className="field-hint">
        In Home Assistant, open your profile, then Security, and create a long-lived access token. Ruru only reads with it, and keeps it in a file only your desktop account can read.
      </span>
      <div className="settings-test" aria-live="polite">
        <button type="button" aria-label="Test Home Assistant" onClick={() => void runTest()} disabled={!ready || test.kind === "testing"}>
          {test.kind === "testing" ? "Testing…" : "Test"}
        </button>
        {test.kind === "ok" && (
          <p className="test-ok">
            Connected. Found {listed.length} {listed.length === 1 ? "entity" : "entities"}.
          </p>
        )}
        {test.kind === "failed" && (
          <p className="test-failed" role="alert">
            {test.message}
          </p>
        )}
      </div>

      {home.url.trim() !== "" && (
        <>
          <fieldset className="dynamic-priority">
            <legend className="field-label">Sensors</legend>
            <span className="field-hint">Doors, locks, beams and motion help the AI most. People are sent as home or away, never by name.</span>
            <span className="field-hint">Choose the sensors that can set off your alarm, so Ruru can say which one did.</span>
            {listed.length > 0 ? (
              <div className="field">
                <input type="text" aria-label="Find an entity" placeholder="Find an entity" value={find} autoComplete="off" spellCheck={false} onChange={(event) => setFind(event.target.value)} />
              </div>
            ) : (
              <span className="field-hint">Choose Test to list your entities.</span>
            )}
            {shown.length > 0 && (
              <div className="choices">
                {shown.map(({ id, name }) => (
                  <label key={id} className="field-check" title={id}>
                    <input type="checkbox" checked={home.entities.includes(id)} onChange={(event) => onHome({ entities: toggle(home.entities, id, event.target.checked) })} />
                    <span>{name}</span>
                  </label>
                ))}
              </div>
            )}
            {listed.length > 0 && shown.length === 0 && <span className="field-hint">Nothing found.</span>}
            {more > 0 && <span className="field-hint">And {more} more. Type to find one.</span>}
          </fieldset>

          <div className="settings-part" role="group" aria-labelledby="home-alarm-title">
            <Title id="home-alarm-title">While the alarm is on</Title>
            <div className="field">
              <label className="field-label" htmlFor="home-alarm">
                Alarm
              </label>
              <select id="home-alarm" value={home.alarm} aria-describedby="home-alarm-hint" onChange={(event) => onHome({ alarm: event.target.value })}>
                <option value="">None</option>
                {home.alarm && !alarms.some(({ id }) => id === home.alarm) && <option value={home.alarm}>{home.alarm}</option>}
                {alarms.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              <span id="home-alarm-hint" className="field-hint">
                While it is on, the AI checks each alert about a person or vehicle, even with Incident analysis off. Threat detected turns on in Home Assistant only when the AI confirms one.
              </span>
            </div>
            {noAi && home.alarm !== "" && (
              <p className="security-warning" role="note">
                No AI is chosen, so nothing is checked and Threat detected is unavailable. Choose one under The AI.
              </p>
            )}
            {home.alarm !== "" && (
              <fieldset className="dynamic-priority">
                <legend className="field-label">Alarm cameras</legend>
                <label className="field-check">
                  <input id="home-every-camera" type="checkbox" checked={home.everyCamera} onChange={(event) => onHome({ everyCamera: event.target.checked })} />
                  <span>All cameras</span>
                </label>
                {!home.everyCamera && (
                  <div className="choices">
                    {choices.map((camera) => (
                      <label key={camera} className="field-check">
                        <input type="checkbox" checked={home.chosen.includes(camera)} onChange={(event) => onHome({ chosen: toggle(home.chosen, camera, event.target.checked) })} />
                        <span>{cameraLabel(camera)}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}
            <p className="security-state">
              {agent.home.checks} of {agent.home.checkLimit} alarm checks used in the last hour.
            </p>
          </div>
        </>
      )}
    </>
  );
}
