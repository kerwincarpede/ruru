import { useEffect, useState, type FormEvent } from "react";
import { cameraLabel } from "../app/frigate";
import { saveSecurityAgent, securityAgent, testSecurityGotify, type SecurityAgent } from "../app/api";
import { aiGets, aiInput, reportAiGets, savedDraft } from "./aiDraft";
import { reportInput, savedReportDraft } from "./reportDraft";
import ReportSettings from "./ReportSettings";
import SecurityAi from "./SecurityAi";
import SecurityReports from "./SecurityReports";
import { message } from "./securityText";

interface SecurityAgentPageProps {
  /** Every camera on the Frigate server, in Frigate's order. */
  cameras: string[];
  onClose: () => void;
}

type Test = { kind: "idle" } | { kind: "testing" } | { kind: "ok" } | { kind: "failed"; message: string };

/** How the service is doing, in a few words. */
function state(agent: SecurityAgent): string {
  if (!agent.enabled) return agent.running ? "Turning off…" : "Security agent is off";
  if (!agent.running) return "Security agent is not running";
  return agent.connected ? "Security agent is connected" : "Security agent is connecting…";
}

/** Settings › Security agent: the Ubuntu service that sends a picture and updates during an incident. */
export default function SecurityAgentPage({ cameras, onClose }: SecurityAgentPageProps) {
  // Refreshed for the state line only; the form keeps what the user typed.
  const [agent, setAgent] = useState<SecurityAgent | null>(null);
  const [saved, setSaved] = useState<SecurityAgent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await securityAgent();
        if (!active) return;
        setAgent(next);
        setSaved((current) => current ?? next);
        setLoadError(null);
      } catch (error) {
        if (active) setLoadError(message(error));
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  if (!agent || !saved) {
    return (
      <div className="settings-body">
        <h3 className="settings-title">Security agent</h3>
        <div className="settings-content">
          {loadError && (
            <p className="test-failed" role="alert">
              {loadError}
            </p>
          )}
        </div>
      </div>
    );
  }
  return <SecurityAgentForm agent={agent} saved={saved} cameras={cameras} onClose={onClose} />;
}

function SecurityAgentForm({ agent, saved, cameras, onClose }: SecurityAgentPageProps & { agent: SecurityAgent; saved: SecurityAgent }) {
  const [enabled, setEnabled] = useState(saved.enabled);
  // Null until changed here, so a change made in Home Assistant shows and stays.
  const [analysis, setAnalysis] = useState<boolean | null>(null);
  const [everyCamera, setEveryCamera] = useState(saved.cameras.length === 0);
  const [chosen, setChosen] = useState(saved.cameras);
  const [alerts, setAlerts] = useState(saved.alerts);
  const [detections, setDetections] = useState(saved.detections);
  const [gotifyUrl, setGotifyUrl] = useState(saved.gotifyUrl);
  const [gotifyToken, setGotifyToken] = useState("");
  const [linkAddress, setLinkAddress] = useState(saved.linkAddress);
  const [ai, setAi] = useState(() => savedDraft(saved));
  const [report, setReport] = useState(() => savedReportDraft(saved.report));
  const [test, setTest] = useState<Test>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // A chosen camera Frigate no longer lists stays, so it can be unticked.
  const choices = [...cameras, ...saved.cameras.filter((name) => !cameras.includes(name))];
  const tokenSaved = saved.gotifyTokenSaved && gotifyUrl.trim().replace(/\/+$/, "") === saved.gotifyUrl;

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      await testSecurityGotify(gotifyUrl, gotifyToken || null);
      setTest({ kind: "ok" });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!everyCamera && chosen.length === 0) return setSaveError("Choose at least one camera, or All cameras.");
    setSaving(true);
    setSaveError(null);
    try {
      await saveSecurityAgent({
        enabled,
        analysis,
        cameras: everyCamera ? [] : chosen,
        alerts,
        detections,
        gotifyUrl,
        gotifyToken: gotifyToken || null,
        linkAddress,
        ai: aiInput(ai),
        instructions: ai.instructions,
        normal: ai.normal,
        report: reportInput(report),
      });
      onClose();
    } catch (error) {
      setSaveError(message(error));
      setSaving(false);
    }
  };

  return (
    <form className="settings-body" onSubmit={save}>
      <h3 className="settings-title">Security agent</h3>
      <div className="settings-content">
        <div className="field-check">
          <input
            id="security-enabled"
            type="checkbox"
            aria-describedby="security-enabled-hint"
            checked={enabled}
            data-autofocus
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <label className="field-label" htmlFor="security-enabled">
            Turn on the security agent
          </label>
          <span id="security-enabled-hint" className="field-hint">
            Sends you a picture when Frigate raises an alert or Home Assistant asks, then updates until it is over and a report. It runs apart from the wall, even while the wall is
            closed, and needs the Home Assistant connection.
          </span>
        </div>
        <div className="settings-results">
          <p className="security-state" role="status">
            {state(agent)}
          </p>
          {agent.message && (
            <p className="test-failed" role="alert">
              {agent.message}
            </p>
          )}
        </div>
        <SecurityReports agent={agent} />
        <section className="settings-section" aria-labelledby="security-incidents-title">
          <h4 id="security-incidents-title">Incidents</h4>
          <div className="field-check">
            <input
              id="security-analysis"
              type="checkbox"
              aria-describedby="security-analysis-hint"
              checked={analysis ?? agent.analysis}
              onChange={(event) => setAnalysis(event.target.checked)}
            />
            <label className="field-label" htmlFor="security-analysis">
              Incident analysis
            </label>
            <span id="security-analysis-hint" className="field-hint">
              Starts an incident when Frigate reports one. Turned off, only requests run. Home Assistant has the same switch.
            </span>
          </div>
          <fieldset className="dynamic-priority">
            <legend className="field-label">Start on</legend>
            <label className="field-check">
              <input type="checkbox" checked={alerts} onChange={(event) => setAlerts(event.target.checked)} />
              <span>Alerts</span>
            </label>
            <label className="field-check">
              <input type="checkbox" checked={detections} onChange={(event) => setDetections(event.target.checked)} />
              <span>Detections</span>
            </label>
          </fieldset>
          <fieldset className="dynamic-priority">
            <legend className="field-label">Cameras</legend>
            <label className="field-check">
              <input type="checkbox" checked={everyCamera} onChange={(event) => setEveryCamera(event.target.checked)} />
              <span>All cameras</span>
            </label>
            {!everyCamera &&
              choices.map((camera) => (
                <label key={camera} className="field-check">
                  <input
                    type="checkbox"
                    checked={chosen.includes(camera)}
                    onChange={(event) => setChosen((now) => (event.target.checked ? [...now, camera] : now.filter((name) => name !== camera)))}
                  />
                  <span>{cameraLabel(camera)}</span>
                </label>
              ))}
          </fieldset>
        </section>
        <section className="settings-section" aria-labelledby="security-gotify-title">
          <h4 id="security-gotify-title">Gotify</h4>
          <div className="field-row">
            <div className="field field-grow">
              <label className="field-label" htmlFor="security-gotify-url">
                Gotify URL
              </label>
              <input
                id="security-gotify-url"
                type="text"
                inputMode="url"
                value={gotifyUrl}
                placeholder="https://gotify.local"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setGotifyUrl(event.target.value);
                  setTest({ kind: "idle" });
                }}
              />
            </div>
            <div className="field field-grow">
              <label className="field-label" htmlFor="security-gotify-token">
                Application token
              </label>
              <input
                id="security-gotify-token"
                type="password"
                value={gotifyToken}
                placeholder={tokenSaved ? "Saved" : ""}
                autoComplete="off"
                onChange={(event) => {
                  setGotifyToken(event.target.value);
                  setTest({ kind: "idle" });
                }}
              />
            </div>
          </div>
          <span className="field-hint">Ruru keeps the token in a file only your desktop account can read. Leave the URL empty to send nothing to Gotify.</span>
          <div className="settings-test" aria-live="polite">
            <button type="button" onClick={() => void runTest()} disabled={!gotifyUrl.trim() || (!gotifyToken && !tokenSaved) || test.kind === "testing"}>
              {test.kind === "testing" ? "Testing…" : "Test"}
            </button>
            {test.kind === "ok" && <p className="test-ok">Sent. Check your phone.</p>}
            {test.kind === "failed" && (
              <p className="test-failed" role="alert">
                {test.message}
              </p>
            )}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="security-link-address">
              Link address
            </label>
            <input
              id="security-link-address"
              type="text"
              inputMode="url"
              aria-describedby="security-link-address-hint"
              value={linkAddress}
              placeholder="http://192.168.1.10:8790"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setLinkAddress(event.target.value)}
            />
            <span id="security-link-address-hint" className="field-hint">
              Where your phone reaches this computer, with a free port. Gotify cannot store pictures, so Ruru serves them there, unencrypted, at links that cannot be
              guessed and stop working after 7 days. Leave it empty to send Gotify messages without pictures.
            </span>
          </div>
        </section>
        <SecurityAi agent={agent} saved={saved} draft={ai} onChange={setAi} />
        <ReportSettings saved={saved} live={ai} draft={report} onChange={setReport} />
        <section className="settings-section" aria-labelledby="security-sent-title">
          <h4 id="security-sent-title">What is sent where</h4>
          <dl className="security-sent">
            <dt>Home Assistant</dt>
            <dd>The newest picture, the incident’s cameras, objects and reasons, the AI’s assessment, any fault{report.homeAssistant && ", and the last report with one picture"}, through your MQTT broker.</dd>
            <dt>Gotify</dt>
            <dd>The cameras, objects, reason, AI’s assessment{report.gotify && " and report"}, with links to pictures when a link address is set.</dd>
            <dt>Email</dt>
            <dd>{report.email ? "Each report with its pictures, through your mail server to the addresses you entered." : "Nothing."}</dd>
            <dt>AI</dt>
            <dd>{aiGets(ai.provider)}</dd>
            <dt>AI for reports</dt>
            <dd>{reportAiGets((report.ai ?? ai).provider)}</dd>
            <dt>This computer</dt>
            <dd>Every incident with its pictures, assessments and report, for the days you keep them, in files only your desktop account can read.</dd>
          </dl>
        </section>
        {saveError && (
          <p className="test-failed" role="alert">
            {saveError}
          </p>
        )}
      </div>
      <footer className="dialog-foot">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={saving}>
          Save
        </button>
      </footer>
    </form>
  );
}
