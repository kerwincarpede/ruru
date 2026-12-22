import type { Assessment, IncidentItem } from "../app/api";
import Eye from "./Eye";
import { DOING, pending } from "./following";
import { levelLabel, VERDICTS } from "./incidentData";

const BARS = { none: 0, low: 1, medium: 2, high: 3 };

/** The threat as bars that rise, so it never rests on colour alone. */
export function Meter({ threat }: { threat: Assessment["threat"] }) {
  return (
    <svg className="meter" viewBox="0 0 16 14" aria-hidden="true">
      {threat ? (
        [0, 1, 2].map((bar) => <rect key={bar} x={bar * 5.5 + 0.5} y={9 - bar * 4} width="4" height={4.5 + bar * 4} rx="1" className={bar < BARS[threat] ? "is-on" : undefined} />)
      ) : (
        <>
          <rect x="1" y="0.75" width="13.5" height="12.5" rx="3" className="is-dashed" />
          <text x="7.8" y="10.6" textAnchor="middle">
            ?
          </text>
        </>
      )}
    </svg>
  );
}

export function Threat({ threat, yet = false }: { threat: Assessment["threat"]; yet?: boolean }) {
  return (
    <span className={`threat is-${threat ?? "unknown"}`}>
      <Meter threat={threat} />
      {yet ? "Not assessed yet" : levelLabel(threat)}
    </span>
  );
}

/** The threat of an incident, which may still be open. */
export function ItemThreat({ item }: { item: IncidentItem }) {
  return <Threat threat={item.threat} yet={pending(item)} />;
}

/** What Ruru is doing about an incident, if anything. */
export function Busy({ item }: { item: IncidentItem }) {
  return (
    item.doing && (
      <span className="busy">
        <Eye busy />
        {DOING[item.doing.what]}
      </span>
    )
  );
}

/** Whether the owner has answered. */
export function Answered({ item }: { item: IncidentItem }) {
  if (item.response) return <span className="soft">{VERDICTS[item.response]}</span>;
  return item.recent ? <span className="soft">Recent events</span> : <span className="need">No answer yet</span>;
}
