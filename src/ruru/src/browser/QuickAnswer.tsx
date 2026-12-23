import { useEffect, useLayoutEffect, useRef, type FocusEvent, type ReactNode } from "react";
import type { IncidentItem, Verdict } from "../app/api";
import { announce } from "./announce";
import { APART_MS, useAnswers, type Answers, type Given } from "./answers";
import { calm, gesture } from "./gaze";
import Icon from "./Icon";
import { VERDICTS, waits } from "./incidentData";
import { counted, grave, SURE } from "./triage";

const ringed = (target: Element) => {
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
};

function holding(answers: Answers, group: number) {
  return {
    onPointerEnter: () => answers.pause(group),
    onPointerLeave: () => answers.resume(group),
    onFocus: (event: FocusEvent) => ringed(event.target) && answers.pause(group),
    onBlur: () => answers.resume(group),
  };
}

function Given({ item, given }: { item: IncidentItem; given: Given | undefined }) {
  const { answers } = useAnswers();
  const verdict = given?.verdict ?? item.response;
  if (!verdict) return null;
  if (given?.state === "failed") {
    return (
      <>
        <button type="button" className="browser-button" onClick={() => void answers.again()}>
          Try again
        </button>
        <span className="answer-lost">Not saved</span>
      </>
    );
  }
  return (
    <>
      {given?.state === "held" && (
        <button type="button" className="browser-button" aria-label={`Undo ${VERDICTS[verdict]}: ${item.title}`} {...holding(answers, given.group)} onClick={() => answers.undo([item.id])}>
          Undo
        </button>
      )}
      <span className={`answer-given is-${verdict}`}>
        <Icon name="tick" />
        {VERDICTS[verdict]}
      </span>
    </>
  );
}

interface AnswerProps {
  item: IncidentItem;
  asking: boolean;
  onAsking: (asking: boolean) => void;
  main?: boolean;
  together?: boolean;
  children?: ReactNode;
  onGiven?: () => void;
}

export default function Answer({ item, asking, onAsking, main = false, together = main, children, onGiven }: AnswerProps) {
  const { answers, given } = useAnswers();
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  const askedAt = useRef(0);
  const mine = given.get(item.id);
  const open = waits(item) && !mine;
  const sure = open && asking;
  const state = mine?.state ?? (sure ? "asking" : open ? "open" : "answered");
  useEffect(() => {
    if (!sure) return;
    askedAt.current = Date.now();
    box.current?.scrollIntoView?.({ block: "nearest", behavior: calm() ? "instant" : "smooth" });
    announce(SURE);
  }, [sure]);
  useLayoutEffect(() => {
    if (!inside.current || box.current?.contains(document.activeElement)) return;
    const next = box.current?.querySelector<HTMLElement>("[data-first]") ?? box.current?.querySelector<HTMLElement>("button") ?? box.current?.closest("li")?.querySelector("a");
    next?.focus({ preventScroll: true });
  }, [state]);
  const give = (verdict: Verdict) => {
    if (!answers.give([item], verdict, together)) return;
    gesture(true);
    onAsking(false);
    onGiven?.();
  };
  const fine = () => {
    if (!grave(item)) give("dismissed");
    else if (!sure) onAsking(true);
    else if (Date.now() - askedAt.current >= APART_MS) give("dismissed");
  };
  return (
    <div
      ref={box}
      className={`answer-set${main ? " is-main" : ""} is-${state}${mine || !open ? ` has-${mine?.verdict ?? item.response}` : ""}`}
      role="group"
      aria-label={sure ? `${SURE} ${item.title}` : open ? `Was this all fine? ${item.title}` : `Your answer: ${item.title}`}
      onFocus={() => {
        inside.current = true;
      }}
      onBlur={(event) => {
        if (event.relatedTarget) inside.current = false;
      }}
      onKeyDown={(event) => {
        if (!sure || event.key !== "Escape") return;
        event.preventDefault();
        onAsking(false);
      }}
    >
      {sure ? (
        <>
          <p className="answer-sure">{SURE}</p>
          <button key="back" type="button" className="browser-button answer-back" data-first onClick={() => onAsking(false)}>
            Cancel
          </button>
          <button key="sure" type="button" className="browser-button answer-fine" onClick={fine}>
            <Icon name="tick" />
            Yes, all fine
          </button>
        </>
      ) : open ? (
        <>
          {children}
          <button key="real" type="button" className="browser-button answer-real" onClick={() => give("confirmed")}>
            {grave(item) && <Icon name="concern" />}
            {VERDICTS.confirmed}
          </button>
          <button key="fine" type="button" className="browser-button answer-fine" data-first onClick={fine}>
            <Icon name="tick" />
            {VERDICTS.dismissed}
          </button>
        </>
      ) : (
        <Given item={item} given={mine} />
      )}
    </div>
  );
}

export function UndoBar({ all = false, onUndone }: { all?: boolean; onUndone: () => void }) {
  const { answers, given } = useAnswers();
  const entries = [...given];
  const shown = entries.filter(([, one]) => one.state === "held" && (all || one.together));
  const newest = Math.max(...shown.map(([, one]) => one.group));
  const held = shown.filter(([, one]) => one.group === newest);
  const lost = entries.filter(([, one]) => one.state === "failed" && (all || one.together));
  const group = held.length > 0 ? newest : null;
  useEffect(() => () => void (group !== null && answers.resume(group)), [answers, group]);
  if (held.length === 0 && lost.length === 0) return null;
  const [, one] = held[0] ?? lost[0];
  if (held.length === 0) {
    return (
      <div className="undo-bar is-lost" role="alert">
        <p>{lost.length === 1 ? `Your answer was not saved: ${one.title}` : `${lost.length} answers were not saved`}</p>
        <button type="button" className="browser-button" onClick={() => void answers.again()}>
          Try again
        </button>
      </div>
    );
  }
  return (
    <div className="undo-bar" key={newest}>
      <Icon name="tick" />
      <p>
        <b>{VERDICTS[one.verdict]}</b> <span>{held.length === 1 ? one.title : counted(held.length, "incident")}</span>
      </p>
      <button
        type="button"
        className="browser-button"
        aria-label={`Undo ${VERDICTS[one.verdict]}: ${held.length === 1 ? one.title : counted(held.length, "incident")}`}
        {...holding(answers, newest)}
        onClick={() => {
          answers.undo(held.map(([id]) => id));
          onUndone();
        }}
      >
        Undo
      </button>
    </div>
  );
}
