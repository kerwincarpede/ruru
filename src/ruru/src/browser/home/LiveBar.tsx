import "./live-bar.css";
import type { IncidentItem } from "../../app/api";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { incidentAddress } from "../address";
import PageLink from "../PageLink";
import { heard } from "./front";

export interface LiveBarProps {
  incident: IncidentItem;
}

export default function LiveBar({ incident }: LiveBarProps) {
  const { alarm, title } = heard(incident);
  return (
    <PageLink to={incidentAddress(incident.id)} incident={incident.id} className="live-bar">
      <Icon name={alarm ? "siren" : "camera"} />
      <span className="live-bar-text">{alarm ? <Name oneLine>{{ ...title, before: "Alarm: " }}</Name> : `Happening now: ${incident.title}`}</span>
      <em>Open</em>
    </PageLink>
  );
}
