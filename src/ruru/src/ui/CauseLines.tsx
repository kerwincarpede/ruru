import "./ui.css";
import type { IncidentItem } from "../app/api";
import { causeOf } from "../browser/cause";
import Icon from "./Icon";
import Name from "./Name";

interface CauseLinesProps {
  item: IncidentItem;
  named?: boolean;
  alarmsOnly?: boolean;
  oneLine?: boolean;
}

export default function CauseLines({ item, named = false, alarmsOnly = false, oneLine = false }: CauseLinesProps) {
  const { alarm, icon, saw, words, later } = causeOf(item);
  const lead = item.startedBy.kind === "alarm" && words.names[0] !== "Alarm" ? { ...words, before: "Alarm: " } : words;
  const told = saw ? { ...words, before: "Started by ", after: `: ${saw}` } : lead;
  return (
    <>
      {(alarm || !alarmsOnly) && (
        <span className={alarm ? "cause is-alarm" : "cause"}>
          <Icon name={icon} />
          <Name oneLine={oneLine}>{named ? told : words}</Name>
        </span>
      )}
      {later.map((one, index) => (
        <span key={index} className="cause is-alarm">
          <Icon name="siren" />
          <Name oneLine={oneLine}>{one}</Name>
        </span>
      ))}
    </>
  );
}
