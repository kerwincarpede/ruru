import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { deleteSecurityReport, respondToIncident, type IncidentDetail, type IncidentItem, type Verdict } from "../app/api";
import { SignedOut } from "../app/bridge";
import Dialog from "../app/Dialog";
import { message } from "../settings/securityText";
import { useAccess } from "./access";
import { INCIDENTS, incidentAddress, incidentIn } from "./address";
import { announce } from "./announce";
import { APART_MS } from "./answers";
import { goNext } from "./arrival";
import { gesture } from "./gaze";
import { openPath } from "./history";
import Icon from "./Icon";
import { nextWaiting, reportAddress, VERDICTS } from "./incidentData";
import { useSaved } from "./saved";
import { grave, SURE } from "./triage";

const settled = (since: number) => Date.now() - since >= APART_MS;

function More({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        button.current?.focus();
      } else if (menu.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={menu} className="incident-more">
      <button ref={button} type="button" className="browser-button is-square" aria-label="More" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        <Icon name="more" />
      </button>
      {open && <div className="incident-extra">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function Onward({ next, left, answered }: { next: IncidentItem | null; left: number; answered: boolean }) {
  if (!next) return <p className="answer-last">{answered ? "That was the last one. Nothing else needs you." : "Nothing else needs an answer."}</p>;
  return (
    <a
      href={incidentAddress(next.id)}
      className={`browser-button answer-next${answered ? " is-primary" : ""}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        goNext(incidentAddress(next.id));
      }}
    >
      <span>
        <b>Next:</b> {next.title}
      </span>{" "}
      {left > 1 && <small>{left} left</small>}
      <Icon name="next" />
    </a>
  );
}

interface AnswerProps {
  incident: IncidentDetail;
  replace: (incident: IncidentDetail) => void;
  onDeleted: () => void;
  bar: RefObject<HTMLElement | null>;
}

export default function Answer({ incident, replace, onDeleted, bar }: AnswerProps) {
  const { id, response } = incident;
  const access = useAccess();
  const { items } = useSaved();
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const [doubted, setDoubted] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const move = useRef(false);
  const askedAt = useRef(0);
  const asking = response === null || changing;
  const sure = asking && doubted && grave(incident);
  useEffect(() => {
    if (!move.current) return;
    move.current = false;
    const found = (selector: string) => bar.current?.querySelector<HTMLElement>(selector);
    (sure ? found("[data-first]") : asking ? (found("[aria-pressed=true]") ?? found("[data-verdict=dismissed]")) : (found(".answer-next") ?? found(".answer-change")))?.focus();
  }, [asking, sure, bar]);

  useEffect(() => {
    if (!sure) return;
    askedAt.current = Date.now();
    announce(SURE);
  }, [sure]);

  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (problem) {
      if (!(problem instanceof SignedOut)) setFailure(message(problem));
    }
    setBusy(false);
  };
  const waiting = access === "incident" || !items ? null : nextWaiting(items, id);
  const respond = (given: Verdict) =>
    act(async () => {
      if (given !== response) {
        replace(await respondToIncident(id, given));
        gesture(true);
        setAnswered(true);
        const then = waiting && (waiting.next ? ` Next: ${waiting.next.title}` : " Nothing else needs you.");
        announce(`Saved: ${VERDICTS[given]}.${then ?? ""}`);
      }
      move.current = true;
      setChanging(false);
      setDoubted(false);
    });
  const doubt = (next: boolean) => {
    move.current = true;
    setDoubted(next);
  };
  const confirm = () => {
    if (settled(askedAt.current)) void respond("dismissed");
  };
  const choose = (verdict: Verdict) => {
    if (verdict === "dismissed" && response !== "dismissed" && grave(incident)) doubt(true);
    else void respond(verdict);
  };
  const remove = () =>
    act(async () => {
      setDeleting(false);
      await deleteSecurityReport(id);
      if (incidentIn(window.location.pathname) !== id) return;
      onDeleted();
      openPath(INCIDENTS);
    });
  const last = incident.responses[incident.responses.length - 1];
  const more = (
    <More>
      {(close) => (
        <>
          <a className="browser-button" href={reportAddress(id)} download onClick={close}>
            Export
          </a>
          {access === "admin" && incident.ended !== null && (
            <button
              type="button"
              className="browser-button is-danger"
              onClick={() => {
                close();
                setDeleting(true);
              }}
            >
              Delete
            </button>
          )}
        </>
      )}
    </More>
  );
  const choice = (verdict: Verdict) => (
    <button type="button" className={`browser-button${response === verdict ? " is-given" : ""}`} data-verdict={verdict} aria-pressed={response === verdict} onClick={() => choose(verdict)}>
      <Icon name={verdict === "dismissed" ? "tick" : "concern"} />
      {VERDICTS[verdict]}
    </button>
  );
  return (
    <section className={`incident-answer${asking ? " is-asking" : ""}${asking && !incident.recent ? " is-yours" : ""}`} aria-label="Your answer" ref={bar}>
      {failure && (
        <p className="incident-failure" role="alert">
          {failure}
        </p>
      )}
      {asking ? (
        <>
          <p className="answer-line" id="answer-question">
            {sure ? SURE : incident.ended === null ? "Is this fine?" : "Was this all fine?"}
          </p>
          <div className="answer-row">
            <div
              className="answer-choices"
              role="group"
              aria-labelledby="answer-question"
              aria-busy={busy}
              onKeyDown={(event) => {
                if (!sure || event.key !== "Escape") return;
                event.preventDefault();
                doubt(false);
              }}
            >
              {sure ? (
                <>
                  <button key="back" type="button" className="browser-button" data-first onClick={() => doubt(false)}>
                    Cancel
                  </button>
                  <button key="sure" type="button" className="browser-button" onClick={confirm}>
                    <Icon name="tick" />
                    Yes, all fine
                  </button>
                </>
              ) : (
                <>
                  {choice("confirmed")}
                  {choice("dismissed")}
                </>
              )}
            </div>
            {more}
          </div>
        </>
      ) : (
        <>
          <p className="answer-line is-done">
            <Icon name={response === "dismissed" ? "tick" : "concern"} />
            <span>
              <b>{VERDICTS[response]}</b>
              {last?.by && <span className="soft">, says {last.by}</span>}
            </span>
            <button
              type="button"
              className="text-link answer-change"
              onClick={() => {
                move.current = true;
                setChanging(true);
              }}
            >
              Change
            </button>
          </p>
          <div className="answer-row">
            {waiting ? <Onward {...waiting} answered={answered} /> : <p className="answer-last">{answered ? "Saved with the incident. Thank you." : ""}</p>}
            {more}
          </div>
        </>
      )}
      {deleting && (
        <Dialog title="Delete this incident?" className="incident-delete" onClose={() => setDeleting(false)}>
          <p>Its pictures and report are deleted from Ruru’s computer. This can’t be undone. Frigate keeps its own recordings.</p>
          <div className="dialog-actions">
            <button type="button" className="browser-button" data-autofocus onClick={() => setDeleting(false)}>
              Keep it
            </button>
            <button type="button" className="browser-button is-danger" onClick={() => void remove()}>
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
