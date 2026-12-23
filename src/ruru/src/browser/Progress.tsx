import type { IncidentDetail } from "../app/api";
import Eye from "./Eye";
import { progress } from "./following";
import Icon from "./Icon";
import { exactClock, lasting } from "../app/times";

const SLOW = 2;
const PHASES = ["Watching", "Writing", "Checking"];

interface ProgressProps {
  incident: IncidentDetail;
  now: number;
  error: string | null;
  read: number;
  grew: boolean;
}

function phaseOf({ ended, doing }: IncidentDetail): number {
  if (ended === null) return 0;
  return doing?.what === "checking" ? 2 : 1;
}

function Stages({ phase }: { phase: number }) {
  return (
    <ol className="phases" aria-label="Stages">
      {PHASES.map((name, index) => (
        <li key={name} className={index < phase ? "is-past" : undefined} aria-current={index === phase ? "step" : undefined}>
          {name}
        </li>
      ))}
    </ol>
  );
}

export default function Progress({ incident, now, error, read, grew }: ProgressProps) {
  if (error) {
    return (
      <p className="doing is-lost" role="alert">
        <Eye resting />
        <span>
          {error} Nothing new since {exactClock(read)}.
        </span>
      </p>
    );
  }
  const line = progress(incident, now);
  if (!line) {
    if (!grew) return null;
    return (
      <div className="doing is-done">
        <Icon name="tick" />
        <p>{incident.report ? "The report is ready. This page is complete." : "It is over. The AI confirmed no person or vehicle, so there is no report."}</p>
        {incident.report && <Stages phase={PHASES.length} />}
      </div>
    );
  }
  const seconds = incident.doing ? Math.floor(now - incident.doing.since) : 0;
  return (
    <div className="doing">
      <Eye busy={line.busy} resting={!line.busy} />
      <p>{line.text}</p>
      {seconds > SLOW && <small>{lasting(seconds)}</small>}
      <Stages phase={phaseOf(incident)} />
    </div>
  );
}
