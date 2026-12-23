import "./details.css";
import type { IncidentDetail } from "../../app/api";
import { IconButton } from "../../ui/Button";
import { Loading } from "../../ui/State";

export interface ReportProps {
  detail: IncidentDetail | null;
  onClose: () => void;
}

export default function Report({ detail, onClose }: ReportProps) {
  return (
    <section className="report" aria-label="Report">
      <IconButton icon="close" label="Close the report" kind="flat" onClick={onClose} />
      {detail ? detail.report?.summary.map(({ text }, index) => <p key={index}>{text}</p>) : <Loading />}
    </section>
  );
}
