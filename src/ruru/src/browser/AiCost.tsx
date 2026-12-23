import { useEffect, useState } from "react";
import { incidentCost, type IncidentDetail } from "../app/api";
import { costText } from "./costText";

export default function AiCost({ incident }: { incident: IncidentDetail }) {
  const { id, assessments, doing, report } = incident;
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    const show = (next: string | null) => {
      if (!stopped) setText(next);
    };
    incidentCost(id).then(
      (cost) => show(costText(cost)),
      () => show(null),
    );
    return () => {
      stopped = true;
    };
  }, [id, assessments.length, doing?.what, doing?.since, report?.finished]);
  return text === null ? null : <p className="soft">AI cost: {text}</p>;
}
