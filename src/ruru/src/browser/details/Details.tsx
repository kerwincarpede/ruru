import "./details.css";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import AnswerButtons from "../../ui/AnswerButtons";
import Button from "../../ui/Button";
import ThreatChip from "../../ui/ThreatChip";
import { useAccess } from "../access";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";
import { useKeys } from "../keys";
import { useAnswer, useAnswered } from "../useAnswer";

export interface DetailsProps {
  item: IncidentItem;
  detail: IncidentDetail | null;
  error: string | null;
  onReport: () => void;
  inline?: boolean;
}

export default function Details({ item, detail, error, onReport, inline = false }: DetailsProps) {
  const settled = useAccess() === "incident" || inline;
  const panel = usePlacePart((place) => place.panel);
  const { showPanel } = usePlaceActions();
  const answer = useAnswer();
  const { response } = useAnswered(item);
  const open = settled || panel;
  useKeys({ d: () => showPanel(!panel) }, { on: !settled });
  useKeys({ Escape: () => showPanel(false) }, { on: !settled && panel });
  return (
    <aside className={["details", open && "is-open", settled && "is-inline"].filter(Boolean).join(" ")} aria-label="Details" hidden={!open}>
      <ThreatChip threat={item.threat} />
      {error && <p role="alert">{error}</p>}
      {detail?.report && <Button onClick={onReport}>Report</Button>}
      {!inline && <AnswerButtons answer={response} onAnswer={(verdict) => answer([item], verdict)} />}
    </aside>
  );
}
