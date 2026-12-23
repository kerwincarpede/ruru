import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { cameraLabel } from "../app/frigate";
import { saveSecurityAgent, securityAgent, type ReportItem, type SecurityAgent } from "../app/api";
import { aiGets, reportAiGets, reviewerGets, type AiDraft } from "./aiDraft";
import Fold from "./Fold";
import type { ReportDraft } from "./reportDraft";
import { homeNow } from "./homeDraft";
import SaveBar from "./SaveBar";
import SecurityAi from "./SecurityAi";
import SecurityDelivery from "./SecurityDelivery";
import { aiNow, changed, deliveryNow, draftOf, inputOf, PARTS, problemFrom, problemWith, reportProvider, savedNow, sentNow, toldNow, unsavedParts, watchNow, type Part, type Problem, type SecurityDraft } from "./securityDraft";
import SecurityHome from "./SecurityHome";
import SecurityReports from "./SecurityReports";
import { message, type Test } from "./securityText";
import SecurityTexts from "./SecurityTexts";

interface SecurityAgentPageProps {
  cameras: string[];
  onClose?: () => void;
  onSaved?: (agent: SecurityAgent) => void;
  onStatus?: (agent: SecurityAgent) => void;
  remote?: boolean;
}

function state(agent: SecurityAgent): string {
  if (!agent.enabled) return agent.running ? "Turning off…" : "Security agent is off";
  if (!agent.running) return "Security agent is not running";
  return agent.connected ? "Security agent is connected" : "Security agent is connecting…";
}

export default function SecurityAgentPage({ cameras, onClose, onSaved, onStatus, remote = false }: SecurityAgentPageProps) {
  const Title = remote ? "h1" : "h3";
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
        onStatus?.(next);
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
  }, [onStatus]);

  if (!agent || !saved) {
    return (
      <div className="settings-body">
        <Title className="settings-title">Security agent</Title>
        <div className="settings-content">
          {loadError ? (
            <p className="test-failed" role="alert">
              {loadError}
            </p>
          ) : (
            <p className="field-hint">Loading…</p>
          )}
        </div>
      </div>
    );
  }
  const store = (next: SecurityAgent) => {
    setAgent(next);
    setSaved(next);
    onSaved?.(next);
  };
  return <SecurityAgentForm agent={agent} saved={saved} cameras={cameras} onClose={onClose} onSaved={store} remote={remote} />;
}

const LINK = "part";
const linked = (): Part | null => {
  const name = new URLSearchParams(window.location.search).get(LINK);
  return PARTS.find(({ part }) => part === name)?.part ?? null;
};

function useOpenPart(remote: boolean) {
  const [open, setOpen] = useState<Part | null>(() => (remote ? linked() : null));
  const heads = useRef(new Map<Part, HTMLButtonElement | null>());
  const held = useRef<{ part: Part; top: number } | null>(null);

  const show = useCallback(
    (part: Part | null, touched = part) => {
      const head = touched && heads.current.get(touched);
      if (head) held.current = { part: touched, top: head.getBoundingClientRect().top };
      setOpen(part);
      if (remote) window.history.replaceState(window.history.state, "", part ? `${window.location.pathname}?${LINK}=${part}` : window.location.pathname);
    },
    [remote],
  );
  useLayoutEffect(() => {
    const was = held.current;
    const head = was && heads.current.get(was.part);
    held.current = null;
    if (!was || !head) return;
    const scroller = (remote ? null : head.closest(".settings-content")) ?? document.scrollingElement ?? document.documentElement;
    scroller.scrollTop += head.getBoundingClientRect().top - was.top;
  }, [open, remote]);
  useEffect(() => {
    const first = remote && linked();
    if (first) heads.current.get(first)?.scrollIntoView?.({ block: "start" });
  }, [remote]);

  const head = (part: Part) => (element: HTMLButtonElement | null) => {
    heads.current.set(part, element);
  };
  return { open, show, head };
}

function SecurityAgentForm({ agent, saved, cameras, onClose, onSaved, remote = false }: SecurityAgentPageProps & { agent: SecurityAgent; saved: SecurityAgent }) {
  const Title = remote ? "h1" : "h3";
  const [draft, setDraft] = useState(() => draftOf(saved));
  const [mailTest, setMailTest] = useState<Test>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [reports, setReports] = useState<ReportItem[] | null>(null);
  const { open, show, head } = useOpenPart(remote);
  const form = useRef<HTMLFormElement>(null);

  const change = (part: Partial<SecurityDraft>) => {
    setDraft((now) => changed(now, part, saved.report.defaultReviewer));
    setProblem(null);
  };
  const changeAi = (part: Partial<AiDraft>) => change({ ai: { ...draft.ai, ...part } });
  const changeReport = (part: Partial<ReportDraft>) => change({ report: { ...draft.report, ...part } });

  const { alerts, detections, everyCamera, chosen, report, ai } = draft;
  const analysis = draft.analysis ?? agent.analysis;
  const choices = [...cameras, ...saved.cameras.filter((name) => !cameras.includes(name))];
  const unsaved = unsavedParts(draft, saved);
  const writer = reportProvider(draft);

  const testMail = (next: Test) => {
    setMailTest(next);
    if (next.kind === "testing") setProblem(null);
  };
  const point = (found: Problem) => {
    setProblem(found);
    if (found.part) show(found.part);
  };
  useEffect(() => {
    if (!problem?.field) return;
    form.current?.querySelector<HTMLElement>(`#${problem.field}`)?.focus();
  }, [problem]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (mailTest.kind === "failed") setMailTest({ kind: "idle" });
    const found = problemWith(draft);
    if (found) return point(found);
    setSaving(true);
    setProblem(null);
    try {
      const next = await saveSecurityAgent(inputOf(draft));
      setDraft((now) => (now === draft ? draftOf(next) : now));
      onSaved?.(next);
      onClose?.();
    } catch (error) {
      point(problemFrom(message(error)));
    }
    setSaving(false);
  };

  const fold = (part: Part) => ({
    id: `security-${part}`,
    title: PARTS.find((item) => item.part === part)?.title ?? "",
    open: open === part,
    unsaved: unsaved.some((name) => name === part),
    header: head(part),
    onToggle: () => show(open === part ? null : part, part),
    remote,
  });
  const where = PARTS.filter(({ part }) => unsaved.some((name) => name === part)).map(({ title }) => title);

  return (
    <form ref={form} className="settings-body" onSubmit={save} noValidate>
      <Title className="settings-title">Security agent</Title>
      <div className="settings-content">
        <div className="field-check">
          <input
            id="security-enabled"
            type="checkbox"
            aria-describedby="security-enabled-hint"
            checked={draft.enabled}
            data-autofocus
            onChange={(event) => change({ enabled: event.target.checked })}
          />
          <label className="field-label" htmlFor="security-enabled">
            Turn on the security agent
          </label>
          <span id="security-enabled-hint" className="field-hint">
            Sends pictures while something is happening, then a report. It runs even while the wall is closed, and needs the Home Assistant connection.
          </span>
        </div>
        <div className="settings-results">
          <p className={`security-state is-line${agent.enabled && agent.running && agent.connected ? " is-well" : ""}`} role="status">
            {state(agent)}
          </p>
          {agent.message && (
            <p className="test-failed" role="alert">
              {agent.message}
            </p>
          )}
        </div>
        <div className="settings-folds">
          <Fold {...fold("watch")} now={watchNow(draft, analysis)}>
            <div className="field-check">
              <input
                id="security-analysis"
                type="checkbox"
                aria-describedby="security-analysis-hint"
                checked={analysis}
                onChange={(event) => change({ analysis: event.target.checked === agent.analysis ? null : event.target.checked })}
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
              <div className="choices">
                <label className="field-check">
                  <input id="security-alerts" type="checkbox" checked={alerts} onChange={(event) => change({ alerts: event.target.checked })} />
                  <span>Alerts</span>
                </label>
                <label className="field-check">
                  <input type="checkbox" checked={detections} onChange={(event) => change({ detections: event.target.checked })} />
                  <span>Detections</span>
                </label>
              </div>
              <span className="field-hint">Alerts are what Frigate finds important. Detections are everything it sees, so many more.</span>
            </fieldset>
            <fieldset className="dynamic-priority">
              <legend className="field-label">Cameras</legend>
              <label className="field-check">
                <input id="security-every-camera" type="checkbox" checked={everyCamera} onChange={(event) => change({ everyCamera: event.target.checked })} />
                <span>All cameras</span>
              </label>
              {!everyCamera && (
                <div className="choices">
                  {choices.map((camera) => (
                    <label key={camera} className="field-check">
                      <input
                        type="checkbox"
                        checked={chosen.includes(camera)}
                        onChange={(event) => change({ chosen: event.target.checked ? [...chosen, camera] : chosen.filter((name) => name !== camera) })}
                      />
                      <span>{cameraLabel(camera)}</span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          </Fold>
          <Fold {...fold("home")} now={homeNow(draft.home, ai.provider === "none")}>
            <SecurityHome
              agent={agent}
              saved={saved.home}
              home={draft.home}
              noAi={ai.provider === "none"}
              cameras={cameras}
              onHome={(part) => change({ home: { ...draft.home, ...part } })}
              remote={remote}
            />
          </Fold>
          <Fold {...fold("ai")} now={aiNow(draft)}>
            <SecurityAi agent={agent} saved={saved} draft={draft} invalid={problem?.field} onAi={changeAi} onReport={changeReport} remote={remote} />
          </Fold>
          <Fold {...fold("told")} now={toldNow(draft, saved)}>
            <SecurityTexts saved={saved} live={ai} report={report} onAi={changeAi} onReport={changeReport} remote={remote} />
          </Fold>
          <Fold {...fold("delivery")} now={deliveryNow(draft)}>
            <SecurityDelivery
              saved={saved}
              linkAddress={draft.linkAddress}
              onLinkAddress={(linkAddress) => change({ linkAddress })}
              report={report}
              onReport={changeReport}
              mailTest={mailTest}
              onMailTest={testMail}
              remote={remote}
            />
          </Fold>
          <Fold {...fold("saved")} now={savedNow(draft, reports)}>
            <SecurityReports agent={agent} keepDays={report.keepDays} invalid={problem?.field} onKeepDays={(keepDays) => changeReport({ keepDays })} onReports={setReports} remote={remote} />
          </Fold>
          <Fold {...fold("sent")} now={sentNow(draft)}>
            <dl className="security-sent">
              <dt>Home Assistant</dt>
              <dd>
                The newest picture, the incident’s cameras, objects and reasons, the AI’s assessment, whether a threat is detected, any fault{report.homeAssistant && ", and the last report with one picture"}, through
                your MQTT broker. Ruru only reads the entities you choose there, and cannot control anything.
              </dd>
              <dt>Gotify</dt>
              <dd>The cameras, objects, reason, AI’s assessment{report.gotify && " and report"}, to each person’s server, with links to pictures when a link address is set.</dd>
              <dt>Email</dt>
              <dd>{report.email ? "Each report with its pictures, through your mail server to the addresses you entered." : "Nothing."}</dd>
              <dt>AI</dt>
              <dd>
                {aiGets(ai.provider)}
                {ai.provider !== "none" && draft.home.url.trim() && " It also gets the changes and states of the Home Assistant entities you chose."}
              </dd>
              <dt>AI for reports</dt>
              <dd>{reportAiGets(writer)}</dd>
              <dt>Second AI</dt>
              <dd>{report.review && writer !== "none" ? reviewerGets(writer) : "Nothing. No second AI checks the reports."}</dd>
              <dt>{remote ? "Ruru’s computer" : "This computer"}</dt>
              <dd>Every incident with its pictures, assessments and report, for the days you keep them, in files only your desktop account can read.</dd>
            </dl>
          </Fold>
        </div>
      </div>
      <SaveBar
        unsaved={unsaved.length > 0}
        where={where.join(", ")}
        error={problem?.message}
        saving={saving}
        remote={remote}
        onClose={onClose}
        onDiscard={() => {
          setDraft(draftOf(saved));
          setProblem(null);
          setMailTest({ kind: "idle" });
        }}
      />
    </form>
  );
}
