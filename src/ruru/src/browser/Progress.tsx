import type { IncidentDetail } from "../app/api";
import Eye from "./Eye";
import { progress } from "./following";
import { exactClock } from "../app/times";

const SLOW = 2;

interface ProgressProps {
  incident: IncidentDetail;
  now: number;
  error: string | null;
  read: number;
}

export default function Progress({ incident, now, error, read }: ProgressProps) {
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
  if (!line) return null;
  const seconds = incident.doing ? Math.floor(now - incident.doing.since) : 0;
  return (
    <p className="doing">
      <Eye busy={line.busy} resting={!line.busy} />
      <span>{line.text}</span>
      {seconds > SLOW && <small>{seconds} s</small>}
    </p>
  );
}
