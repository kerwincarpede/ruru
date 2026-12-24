import { useEffect, useState } from "react";
import { incidentCost, type IncidentCost, type IncidentDetail } from "../../app/api";
import Icon from "../../ui/Icon";
import { costOf } from "./cost";

const REST_MS = 300;

export default function Cost({ detail }: { detail: IncidentDetail }) {
  const { id, assessments, doing, report } = detail;
  const [read, setRead] = useState<IncidentCost | null>(null);
  useEffect(() => {
    let stopped = false;
    const show = (cost: IncidentCost | null) => {
      if (!stopped) setRead(cost);
    };
    const timer = setTimeout(() => {
      incidentCost(id).then(show, () => show(null));
    }, REST_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, assessments.length, doing?.what, doing?.since, report?.finished]);
  if (!read) return null;
  const said = costOf(read);
  return (
    <section className="details-part">
      <h3>
        <Icon name="sparkles" />
        AI cost
      </h3>
      {typeof said === "string" ? (
        <p className="details-none">{said}</p>
      ) : (
        <dl className="details-cost number">
          {said.map(({ value, label }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
