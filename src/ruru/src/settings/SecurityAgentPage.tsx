import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cameraLabel } from "../app/frigate";
import { saveSecurityAgent, securityAgent, type ReportItem, type SecurityAgent } from "../app/api";
import { aiGets, reportAiGets, reviewerGets, type AiDraft } from "./aiDraft";
import Fold from "./Fold";
import type { ReportDraft } from "./reportDraft";
import { homeNow } from "./homeDraft";
import { FieldRow, Group, Note, Row, Standing, SwitchRow, Ticks, Wrong } from "./rows";
import toggled from "./toggled";
import { LiveAi, ReportAi } from "./SecurityAi";
import SecurityDelivery from "./SecurityDelivery";
import { changed, deliveryNow, draftOf, FOLDS, inputOf, PARTS, problemFrom, problemWith, reportProvider, savedNow, sentNow, toldNow, unsavedParts, watchNow, type FoldPart, type Part, type Problem, type SecurityDraft } from "./securityDraft";
import SecurityHome from "./SecurityHome";
import SecurityReports from "./SecurityReports";
import { message, type Test } from "./securityText";
import SecurityTexts, { Editor } from "./SecurityTexts";
import SettingsForm from "./SettingsForm";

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
  const [agent, setAgent] = useState<SecurityAgent | null>(null);
  const [saved, setSaved] = useState<SecurityAgent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const statusCallback = useRef(onStatus);
  useEffect(() => {
    statusCallback.current = onStatus;
  });

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await securityAgent();
        if (!active) return;
        setAgent(next);
        statusCallback.current?.(next);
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
      <div className="settings-pane">
        <div className="settings-groups">{loadError ? <Wrong>{loadError}</Wrong> : <Note>Loading…</Note>}</div>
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
const isFold = (part: Part | null): part is FoldPart => FOLDS.some((fold) => fold.part === part);

function useOpenPart(remote: boolean) {
  const [open, setOpen] = useState<FoldPart | null>(() => {
    const part = remote ? linked() : null;
    return isFold(part) ? part : null;
  });
  const places = useRef(new Map<Part, HTMLElement | null>());
  const held = useRef<{ part: Part; top: number } | null>(null);

  const show = useCallback(
    (part: FoldPart | null, touched = part) => {
      const head = touched && places.current.get(touched);
      if (head) held.current = { part: touched, top: head.getBoundingClientRect().top };
      setOpen(part);
      if (remote) window.history.replaceState(window.history.state, "", part ? `${window.location.pathname}?${LINK}=${part}` : window.location.pathname);
    },
    [remote],
  );
  useLayoutEffect(() => {
    const was = held.current;
    const head = was && places.current.get(was.part);
    held.current = null;
    if (!was || !head) return;
    const scroller = head.closest(".settings-scroll") ?? document.documentElement;
    scroller.scrollTop += head.getBoundingClientRect().top - was.top;
  }, [open]);
  useEffect(() => {
    const first = remote && linked();
    if (first) places.current.get(first)?.scrollIntoView?.({ block: "start" });
  }, [remote]);

  const place = (part: Part) => (element: HTMLElement | null) => {
    places.current.set(part, element);
  };
  return { open, show, place };
}

function SecurityAgentForm({ agent, saved, cameras, onClose, onSaved, remote = false }: SecurityAgentPageProps & { agent: SecurityAgent; saved: SecurityAgent }) {
  const [draft, setDraft] = useState(() => draftOf(saved));
  const [mailTest, setMailTest] = useState<Test>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [discards, setDiscards] = useState(0);
  const [reports, setReports] = useState<ReportItem[] | null>(null);
  const { open, show, place } = useOpenPart(remote);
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
    if (isFold(found.part)) show(found.part);
  };
  useEffect(() => {
    if (!problem?.field) return;
    form.current?.querySelector<HTMLElement>(`#${problem.field}`)?.focus();
  }, [problem]);

  const save = async () => {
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
      point(problemFrom(message(error), draft, saved));
    }
    setSaving(false);
  };

  const wrong = (field: string) => (problem?.field === field ? problem.message : null);
  const fold = (part: FoldPart) => ({
    id: `security-${part}`,
    title: FOLDS.find((item) => item.part === part)?.title ?? "",
    open: open === part,
    unsaved: unsaved.some((name) => name === part),
    header: place(part),
    onToggle: () => show(open === part ? null : part, part),
  });
  const where = PARTS.filter(({ part }) => unsaved.some((name) => name === part)).map(({ title }) => title);
  const well = agent.enabled && agent.running && agent.connected;

  return (
    <SettingsForm
      form={form}
      onSave={() => void save()}
      unsaved={unsaved.length > 0}
      where={where.join(", ")}
      error={problem && !problem.field ? problem.message : null}
      saving={saving}
      offered={agent.enabled && (!agent.running || agent.message !== null)}
      remote={remote}
      onClose={onClose}
      onDiscard={
        remote
          ? () => {
              setDraft(draftOf(saved));
              setProblem(null);
              setMailTest({ kind: "idle" });
              setDiscards((now) => now + 1);
            }
          : undefined
      }
    >
      <Group>
        <SwitchRow
          id="security-enabled"
          label="Turn on the security agent"
          hint="Sends pictures while something is happening, then a report. Needs the Home Assistant connection."
          checked={draft.enabled}
          onChange={(enabled) => change({ enabled })}
        />
        <Row>
          <div className="settings-row-about">
            <Standing mood={well ? "well" : agent.enabled && !agent.running ? "bad" : "off"}>{state(agent)}</Standing>
            {agent.message && <Wrong>{agent.message}</Wrong>}
          </div>
        </Row>
      </Group>
      <div ref={place("ai")} className="settings-part-place">
        <LiveAi key={discards} agent={agent} saved={saved} draft={draft} problem={problem} onAi={changeAi} remote={remote} />
      </div>
      <div ref={place("reports")} className="settings-part-place">
        <ReportAi key={discards} saved={saved} draft={draft} problem={problem} onReport={changeReport} remote={remote} />
      </div>
      <div ref={place("normal")} className="settings-part-place">
        <Group title="Your home">
          <Editor
            id="security-normal"
            label="What is normal at home"
            hint="What should not worry it, such as a neighbour’s cat or when the cleaner comes."
            value={ai.normal}
            original={saved.defaultNormal}
            wrong={wrong("security-normal")}
            onChange={(normal) => changeAi({ normal })}
          />
        </Group>
      </div>
      <Group title="Pictures">
        <div ref={place("before")}>
          <FieldRow
            id="security-before"
            label="Seconds before the trigger"
            hint="From 0 to 60. A picture from this long before is looked at and kept too, and an incident’s video starts there."
            size="short"
            inputMode="numeric"
            value={draft.before}
            wrong={wrong("security-before")}
            onChange={(before) => change({ before })}
          />
        </div>
        <div ref={place("keep")}>
          <FieldRow
            id="report-keep"
            label="Days to keep"
            hint="From 1 to 365. Older incidents are deleted with their reports, pictures and video."
            size="short"
            inputMode="numeric"
            value={report.keepDays}
            wrong={wrong("report-keep")}
            onChange={(keepDays) => changeReport({ keepDays })}
          />
        </div>
      </Group>
      <Group title="More">
        <Fold {...fold("watch")} now={watchNow(draft, analysis)}>
          <SwitchRow
            id="security-analysis"
            label="Incident analysis"
            hint="Starts an incident when Frigate reports one. Turned off, only requests run."
            checked={analysis}
            onChange={(next) => change({ analysis: next === agent.analysis ? null : next })}
          />
          <Ticks
            id="security-alerts"
            label="Start on"
            hint="Alerts are what Frigate finds important. Detections are everything it sees."
            ticks={[
              { value: "alerts", label: "Alerts" },
              { value: "detections", label: "Detections" },
            ]}
            chosen={[...(alerts ? ["alerts"] : []), ...(detections ? ["detections"] : [])]}
            wrong={wrong("security-alerts")}
            onToggle={(kind, on) => change({ [kind]: on })}
          />
          <Ticks
            id="security-every-camera"
            label="Cameras"
            every={{ label: "All cameras", checked: everyCamera, onChange: (next) => change({ everyCamera: next }) }}
            ticks={choices.map((camera) => ({ value: camera, label: cameraLabel(camera) }))}
            chosen={chosen}
            wrong={wrong("security-every-camera")}
            onToggle={(camera, on) => change({ chosen: toggled(chosen, camera, on) })}
          />
        </Fold>
        <Fold {...fold("home")} now={homeNow(draft.home, ai.provider === "none")}>
          <SecurityHome key={discards} agent={agent} saved={saved.home} home={draft.home} noAi={ai.provider === "none"} cameras={cameras} problem={problem} onHome={(part) => change({ home: { ...draft.home, ...part } })} />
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
            problem={problem}
            remote={remote}
          />
        </Fold>
        <Fold {...fold("told")} now={toldNow(draft, saved)}>
          <SecurityTexts saved={saved} live={ai} report={report} onAi={changeAi} onReport={changeReport} />
        </Fold>
        <Fold {...fold("saved")} now={savedNow(reports)}>
          <SecurityReports agent={agent} onReports={setReports} remote={remote} />
        </Fold>
        <Fold {...fold("sent")} now={sentNow(draft)}>
          <dl className="settings-sent">
            <dt>Home Assistant</dt>
            <dd>
              The newest picture, the incident’s cameras, objects and reasons, the AI’s assessment, whether a threat is detected, any fault{report.homeAssistant && ", and the last report with one picture"}, through
              your MQTT broker. Ruru only reads the entities you choose there, and never controls anything.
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
      </Group>
    </SettingsForm>
  );
}
