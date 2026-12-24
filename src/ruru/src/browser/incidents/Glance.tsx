import Owl from "../../app/Owl";
import Icon from "../../ui/Icon";
import ThreatChip from "../../ui/ThreatChip";
import { usePlacePart, usePlaceActions } from "./usePlace";

export default function Glance() {
  const item = usePlacePart((place) => place.item);
  const { showPanel } = usePlaceActions();
  if (!item) return null;
  return (
    <button type="button" className="glance" onClick={() => showPanel(true)}>
      <ThreatChip threat={item.threat} />
      <Owl mood={item.ended === null ? "searching" : item.threat === null ? "puzzled" : "awake"} />
      <p>{item.summary || "The AI has not looked at this incident."}</p>
      <span className="glance-more">
        Details
        <Icon name="chevron-right" />
      </span>
    </button>
  );
}
