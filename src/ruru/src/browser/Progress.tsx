import type { IncidentDetail } from "../app/api";
import Eye from "./Eye";
import { progress } from "./following";
import { exactClock } from "./times";

/** How long something takes before its seconds are worth counting. */
const SLOW = 2;

interface ProgressProps {
  incident: IncidentDetail;
  now: number;
  /** Why the page could not be read again, and when it last was. */
  error: string | null;
  read: number;
}

/** One line on what Ruru is doing about an incident, while there is more to come. */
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
