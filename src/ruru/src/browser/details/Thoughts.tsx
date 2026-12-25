import { useState } from "react";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import Owl from "../../app/Owl";
import { exactClock, lasting } from "../../app/times";
import { plainModels } from "../../settings/models";
import Button from "../../ui/Button";
import ThreatChip from "../../ui/ThreatChip";
import { WorkingDot } from "../../ui/Working";
import { useAccess } from "../access";
import { progress, unfinished } from "../following";
import { useNow } from "../hooks";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";
import { targetOf } from "./diagram";
import Fold from "./Fold";
import { stepNow } from "./now";
import { firstOf, lookText, SURE, toldOf, type Told } from "./told";

const STEPS = 3;
const DOUBTS = 2;
const SLOW = 2;

export function Doing({ detail }: { detail: IncidentDetail }) {
  const now = useNow(unfinished(detail));
  const line = progress(detail, now);
  if (!line) return null;
  const seconds = detail.doing ? Math.floor(now - detail.doing.since) : 0;
  return (
    <p className="details-doing">
      {line.busy && <WorkingDot />}
      {line.text} {seconds > SLOW && <span className="number">{lasting(seconds)}</span>}
    </p>
  );
}

function Said({ told }: { told: Told }) {
  const [whole, setWhole] = useState(false);
  const { statements, from } = told;
  const first = from === "events" ? statements.length : firstOf(statements);
  const shown = whole ? statements : statements.slice(0, first);
  return (
    <>
      {shown.map(({ text }, index) => (
        <p key={index} className="details-lead">
          {text}
        </p>
      ))}
      {shown.length < statements.length && (
        <button type="button" className="details-more" onClick={() => setWhole(true)}>
          Read all
        </button>
      )}
    </>
  );
}

function Steps({ detail, onShown }: { detail: IncidentDetail; onShown: () => void }) {
  const now = usePlacePart((place) => stepNow(detail, place));
  const { jump } = usePlaceActions();
  const steps = detail.report?.diagram?.steps ?? [];
  if (steps.length === 0) return null;
  const go = (index: number) => {
    const target = targetOf(steps[index], detail);
    const picture = "picture" in target ? detail.pictures.find(({ token }) => token === target.picture) : undefined;
    const event = "event" in target ? detail.events[target.event] : undefined;
    const to = picture ?? event;
    jump(to?.at ?? steps[index].at, to?.camera || undefined);
    onShown();
  };
  return (
    <div className="details-steps">
      <Fold
        as="ol"
        label="Step by step"
        most={STEPS}
        more={`Show all ${steps.length} steps`}
        rows={steps.map(({ at, text, seen }, index) => (
          <li key={index}>
            <button type="button" className="details-row" aria-current={index === now ? "step" : undefined} onClick={() => go(index)}>
              <span className="details-time number">{exactClock(at)}</span>
              <span className="details-words">
                {text} {!seen && <span>Not on camera</span>}
              </span>
            </button>
          </li>
        ))}
      />
    </div>
  );
}

function Looks({ detail }: { detail: IncidentDetail }) {
  const [open, setOpen] = useState(false);
  const admin = useAccess() === "admin";
  const { assessments } = detail;
  if (assessments.length < 2) return null;
  return (
    <div className="details-looks">
      <button type="button" className="details-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide" : "Show"} all {assessments.length} looks
      </button>
      {open && (
        <ol aria-label="Every look">
          {assessments.map((look, index) => (
            <li key={index}>
              <p className="details-look">
                <span className="details-time number">{exactClock(look.at)}</span>
                <ThreatChip threat={look.threat} />
              </p>
              {look.title && <p className="details-look-title">{look.title}</p>}
              <p>{lookText(look)}</p>
              {admin && look.model && <p className="details-fine">{plainModels(look.model)}</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

interface ThoughtsProps {
  item: IncidentItem;
  detail: IncidentDetail | null;
  onReport: () => void;
  onShown: () => void;
}

export default function Thoughts({ item, detail, onReport, onShown }: ThoughtsProps) {
  const told = toldOf(item, detail);
  const { stage, threat, confidence, note, problem } = told;
  const busy = item.ended === null || item.doing !== null;
  const doubts = stage === "failed" ? [] : (detail?.report?.uncertainties ?? []);
  return (
    <section className="details-part is-thoughts" aria-label="What the AI thinks">
      <h3>
        <Owl mood={busy ? "searching" : threat ? "awake" : "puzzled"} />
        What the AI thinks
      </h3>
      <p className="details-chips">
        <ThreatChip threat={threat} />
        {confidence && <span>{SURE[confidence]}</span>}
      </p>
      <Said told={told} />
      {note && <p className="details-fine">{note}</p>}
      {problem && (
        <div className="details-problem">
          <p>{problem}</p>
          {stage === "failed" && <p>This does not mean it is safe.{detail && detail.pictures.length > 0 && " Look at the pictures yourself."}</p>}
        </div>
      )}
      {detail && <Doing detail={detail} />}
      {detail && stage !== "failed" && <Steps detail={detail} onShown={onShown} />}
      {doubts.length > 0 && (
        <>
          <h4>Not known</h4>
          <Fold as="ul" most={DOUBTS} more={`Show all ${doubts.length}`} rows={doubts.map((doubt) => <li key={doubt}>{doubt}</li>)} />
        </>
      )}
      {detail && <Looks detail={detail} />}
      {(stage === "done" || stage === "writing" || stage === "checking" || (stage === "waiting" && told.from === "report")) && (
        <Button icon="report" className="details-read" onClick={onReport}>
          {stage === "done" ? "Read the report" : stage === "checking" ? "Read it while it is checked" : stage === "writing" ? "Watch it being written" : "Read what is written"}
        </Button>
      )}
    </section>
  );
}
