import "./details.css";
import type { IncidentDetail, IncidentItem } from "../../app/api";
import AnswerButtons from "../../ui/AnswerButtons";
import Button from "../../ui/Button";
import CauseLines from "../../ui/CauseLines";
import ThreatChip from "../../ui/ThreatChip";
import { useAnswer, useAnswered } from "../useAnswer";

export interface DetailsProps {
  item: IncidentItem;
  detail: IncidentDetail | null;
  error: string | null;
  onReport: () => void;
}

export default function Details({ item, detail, error, onReport }: DetailsProps) {
  const answer = useAnswer();
  const { response } = useAnswered(item);
  return (
    <aside className="details" aria-label="Details">
      <h1>{item.title}</h1>
      <CauseLines item={item} />
      <ThreatChip threat={item.threat} />
      <AnswerButtons answer={response} onAnswer={(verdict) => answer([item], verdict)} />
      {error && <p role="alert">{error}</p>}
      {detail?.report && <Button onClick={onReport}>Report</Button>}
    </aside>
  );
}
