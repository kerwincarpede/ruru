import "./story.css";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { DiagramStep, IncidentDetail, IncidentReport, Statement } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { clock, dayName, exactClock } from "../../app/times";
import { plainModels } from "../../settings/models";
import Button, { IconButton } from "../../ui/Button";
import CauseLines from "../../ui/CauseLines";
import Picture from "../../ui/Picture";
import State, { Loading } from "../../ui/State";
import ThreatChip from "../../ui/ThreatChip";
import { modalOpen } from "../../ui/useModal";
import { WorkingDot } from "../../ui/Working";
import { unfinished } from "../following";
import { useVisit } from "../history";
import { pictureAddress } from "../incidentData";
import { usePlaceActions, usePlacePart, usePlaceStore } from "../incidents/usePlace";
import { useLayout } from "../layout";
import { targetOf } from "./diagram";
import Larger from "./Larger";
import Route, { StepMark } from "./Route";
import Sources from "./Sources";
import { Doing } from "./Thoughts";
import { picturesIn, stageOf, SURE, toldOf, writtenIn, type Stage } from "./told";
import { useSteady } from "./useSteady";
import { useWalk } from "./useWalk";

const HELD = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", " "]);

const STAGES: Partial<Record<Stage, string>> = { writing: "Being written", checking: "Being checked", waiting: "Not finished" };

export interface ReportProps {
  detail: IncidentDetail | null;
  error?: string | null;
  onClose: (kept?: { at: number | null; camera: string | null }) => void;
}

interface Looking {
  detail: IncidentDetail;
  onPicture: (token: string) => void;
  onEvent: (index: number) => void;
}

function Statements({ title, statements, writing, ...looking }: Looking & { title: string; statements: Statement[]; writing: boolean }) {
  if (statements.length === 0) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul>
        {statements.map(({ text, cites }, index) => (
          <li key={index}>
            {text}
            {writing && index === statements.length - 1 ? <span className="story-caret" /> : <Sources {...looking} cites={cites} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Step({ step, index, here, place, onGo, ...looking }: Looking & { step: DiagramStep; index: number; here: boolean; place: string | undefined; onGo: () => void }) {
  return (
    <li className={here ? "story-step is-here" : "story-step"}>
      <button type="button" aria-current={here ? "step" : undefined} onClick={onGo}>
        <StepMark step={step} index={index} here={here} />
        <span className="story-time number">{exactClock(step.at)}</span>
        <span className="story-words">
          {step.text}
          {place && <span className="visually-hidden">, {place}</span>}
          {!step.seen && <small>Not on camera</small>}
        </span>
      </button>
      <Sources {...looking} cites={step.cites} />
    </li>
  );
}

function Trust({ report }: { report: IncidentReport }) {
  const { model, reviewer, corrected } = report;
  return (
    <section className="story-trust" aria-label="Who wrote this">
      <p>
        {model && `Written by ${plainModels(model)}. `}
        {reviewer && `Checked by ${plainModels(reviewer)}: ${corrected || "nothing to correct."} `}
        The AI can be wrong.
      </p>
    </section>
  );
}

function Written({ report, stage, paused, onClose, ...looking }: Looking & { report: IncidentReport; stage: Stage; paused: boolean; onClose: () => void }) {
  const { detail } = looking;
  const { jump } = usePlaceActions();
  const walk = useWalk(detail, paused);
  const { summary, observations, conclusions, uncertainties, diagram, finished } = report;
  const tip = stage === "writing" ? writtenIn(report) : null;
  const steps = diagram?.steps ?? [];
  const goTo = (index: number) => {
    const target = targetOf(steps[index], detail);
    const picture = "picture" in target ? detail.pictures.find(({ token }) => token === target.picture) : undefined;
    const to = picture ?? ("event" in target ? detail.events[target.event] : undefined);
    jump(to?.at ?? steps[index].at, to?.camera || undefined);
    onClose();
  };
  return (
    <>
      <div className="story-lead">
        {summary.map(({ text, cites }, index) => (
          <p key={index}>
            {text}
            {tip === "summary" && index === summary.length - 1 ? <span className="story-caret" /> : <Sources {...looking} cites={cites} />}
          </p>
        ))}
      </div>
      {diagram && steps.length > 0 && (
        <section>
          <h3>What happened</h3>
          <Route detail={detail} diagram={diagram} walk={walk} onPicture={looking.onPicture} />
          <ol className="story-steps" aria-label="Step by step">
            {steps.map((step, index) => (
              <Step key={index} {...looking} step={step} index={index} here={index === walk.current} place={diagram.places[step.place]?.name} onGo={() => goTo(index)} />
            ))}
          </ol>
        </section>
      )}
      <Statements {...looking} title="Seen in the pictures" statements={observations} writing={tip === "observations"} />
      <Statements {...looking} title="What it may mean" statements={conclusions} writing={tip === "conclusions"} />
      {uncertainties.length > 0 && (
        <section>
          <h3>Not known</h3>
          <ul>
            {uncertainties.map((doubt) => (
              <li key={doubt}>{doubt}</li>
            ))}
          </ul>
        </section>
      )}
      {!finished && stage !== "checking" && (
        <div className="story-coming" aria-hidden="true">
          <i />
          <i />
        </div>
      )}
      {finished && <Trust report={report} />}
    </>
  );
}

function Pictures({ detail, onPicture }: Omit<Looking, "onEvent">) {
  const used = detail.report ? picturesIn(detail.report) : [];
  const pictures = used.flatMap((token) => detail.pictures.find((picture) => picture.token === token) ?? []);
  if (pictures.length === 0) return null;
  return (
    <aside className="story-pictures" aria-label="Pictures it used">
      <h3>Pictures it used</h3>
      {pictures.map(({ token, camera, at }) => (
        <button key={token} type="button" onClick={() => onPicture(token)}>
          <Picture src={pictureAddress(detail.id, token)} />
          {cameraLabel(camera)} <span className="number">{exactClock(at)}</span>
        </button>
      ))}
    </aside>
  );
}

function Story({ detail, onClose }: { detail: IncidentDetail; onClose: (kept?: { at: number | null; camera: string | null }) => void }) {
  const store = usePlaceStore();
  const { jump } = usePlaceActions();
  const [larger, setLarger] = useState<string | null>(null);
  const told = toldOf(detail, detail);
  const { report } = detail;
  const written = report && told.stage !== "failed" && (report.finished || report.summary.length > 0) ? report : null;
  const leaveAt = () => {
    const { time, camera } = store.now();
    onClose({ at: time, camera });
  };
  const see = (token: string) => {
    const picture = detail.pictures.find((item) => item.token === token);
    if (picture) jump(picture.at, picture.camera);
    setLarger(token);
  };
  const looking: Looking = {
    detail,
    onPicture: see,
    onEvent: (index) => {
      const { at, camera } = detail.events[index];
      jump(at, camera || undefined);
      leaveAt();
    },
  };
  return (
    <div className="story-grid">
      <article>
        <p className="story-about">
          <ThreatChip threat={told.threat} />
          {told.confidence && <span>{SURE[told.confidence]}</span>}
        </p>
        <h2>{detail.title}</h2>
        <p className="story-about">
          <CauseLines item={detail} named />
          <span className="number">
            {dayName(detail.started)} {clock(detail.started)}
          </span>
        </p>
        {told.stage !== "writing" && <Doing detail={detail} />}
        {written ? (
          <Written {...looking} report={written} stage={told.stage} paused={larger !== null} onClose={leaveAt} />
        ) : (
          <>
            <div className="story-lead">
              {told.statements.map(({ text, cites }, index) => (
                <p key={index}>
                  {text}
                  <Sources {...looking} cites={cites} />
                </p>
              ))}
            </div>
            {told.note && <p className="story-note">{told.note}</p>}
            {told.problem && (
              <div className="story-problem">
                <p>{told.problem}</p>
                {told.stage === "failed" && <p>This does not mean it is safe.{detail.pictures.length > 0 && " Look at the pictures yourself."}</p>}
              </div>
            )}
            {unfinished(detail) ? (
              <div className="story-coming" aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
            ) : (
              !report && <p className="story-note">There is no report.</p>
            )}
          </>
        )}
      </article>
      {written && <Pictures detail={detail} onPicture={see} />}
      {larger && (
        <Larger
          detail={detail}
          token={larger}
          onTurn={see}
          onClose={() => setLarger(null)}
          onGo={() => {
            const picture = detail.pictures.find((item) => item.token === larger);
            if (picture) jump(picture.at, picture.camera);
            setLarger(null);
            leaveAt();
          }}
        />
      )}
    </div>
  );
}

function useBeside(mark: { current: HTMLElement | null }): number {
  const [left, setLeft] = useState(0);
  useLayoutEffect(() => {
    const beside = mark.current?.parentElement;
    const page = document.getElementById("page");
    if (!beside || !page) return;
    const measure = () => setLeft(Math.max(0, beside.getBoundingClientRect().left - page.getBoundingClientRect().left));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(beside);
    observer.observe(page);
    return () => observer.disconnect();
  }, [mark]);
  return left;
}

export default function Report({ detail, error = null, onClose }: ReportProps) {
  const { incident } = useVisit();
  const own = detail?.id === incident ? detail : null;
  const body = useSteady(own, own !== null && unfinished(own));
  const chosen = usePlacePart(({ item }) => item?.id ?? null);
  const mark = useRef<HTMLSpanElement>(null);
  const left = useBeside(mark);
  const met = useRef(false);
  const shut = useRef(onClose);
  useEffect(() => {
    shut.current = onClose;
  });
  useEffect(() => {
    if (chosen === incident) met.current = true;
    else if (met.current) shut.current();
  }, [chosen, incident]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    body.current?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, [body]);
  const { layout } = useLayout();
  useLayoutEffect(() => {
    const stage = mark.current?.parentElement;
    const behind = layout === "desk" ? stage : (stage?.closest(".scene") ?? stage);
    behind?.setAttribute("inert", "");
    return () => behind?.removeAttribute("inert");
  }, [layout]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (modalOpen() || event.defaultPrevented || document.querySelector('[role="menu"]')) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        shut.current();
      } else if (HELD.has(event.key) && !(event.ctrlKey || event.metaKey || event.altKey)) event.stopImmediatePropagation();
    };
    const onWheel = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const timeline = mark.current?.closest(".scene")?.querySelector(".timeline");
    window.addEventListener("keydown", onKey, true);
    timeline?.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      timeline?.removeEventListener("wheel", onWheel, true);
    };
  }, []);
  const stage = own ? STAGES[stageOf(own)] : undefined;
  return (
    <>
      <span ref={mark} hidden />
      {createPortal(
        <section className="story" aria-label="Report" style={{ "--story-left": `${left}px` } as CSSProperties}>
          <header>
            <h2>Report</h2>
            {stage && (
              <span className="story-state">
                {stage !== STAGES.waiting && <WorkingDot />}
                {stage}
              </span>
            )}
            <IconButton icon="close" label="Close the report" kind="flat" onClick={() => onClose()} />
          </header>
          <div ref={body} className="story-body" tabIndex={-1}>
            {own ? (
              <Story key={own.id} detail={own} onClose={onClose} />
            ) : error ? (
              <State mood="puzzled" title={error} alert>
                <Button onClick={() => onClose()}>Close</Button>
              </State>
            ) : (
              <Loading />
            )}
          </div>
        </section>,
        document.getElementById("page") ?? document.body,
      )}
    </>
  );
}
