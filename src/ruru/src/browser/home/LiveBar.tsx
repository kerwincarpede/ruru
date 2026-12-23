import "./live-bar.css";
import type { IncidentItem } from "../../app/api";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { incidentAddress } from "../address";
import { causeOf } from "../cause";
import PageLink from "../PageLink";

export interface LiveBarProps {
  incident: IncidentItem;
}

export default function LiveBar({ incident }: LiveBarProps) {
  const { alarm, words } = causeOf(incident);
  return (
    <PageLink to={incidentAddress(incident.id)} className="live-bar">
      <Icon name="siren" />
      <span className="live-bar-text">{alarm ? <Name oneLine>{{ ...words, before: "Alarm: " }}</Name> : `Happening now: ${incident.title}`}</span>
      <em>Open</em>
    </PageLink>
  );
}
