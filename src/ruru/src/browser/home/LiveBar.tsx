import "./live-bar.css";
import type { IncidentItem } from "../../app/api";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { incidentAddress } from "../address";
import PageLink from "../PageLink";
import { useSaved } from "../saved";
import { heard, sorted } from "./front";

export interface LiveBarProps {
  incident: IncidentItem;
}

export default function LiveBar({ incident }: LiveBarProps) {
  const { alarm, title } = heard(incident);
  return (
    <PageLink to={incidentAddress(incident.id)} incident={incident.id} className={alarm ? "live-bar" : "live-bar is-calm"}>
      <Icon name={alarm ? "siren" : "camera"} />
      <span className="live-bar-text">{alarm ? <Name oneLine>{{ ...title, before: "Alarm: " }}</Name> : `Happening now: ${incident.title}`}</span>
      <em>Open</em>
    </PageLink>
  );
}

/** For what covers the whole page, where the shell's own bar can't be seen. */
export function LiveOver({ besides }: { besides?: string }) {
  const { items } = useSaved();
  const [happening] = sorted(items ?? []).live;
  return happening && happening.id !== besides ? <LiveBar incident={happening} /> : null;
}
