import Owl from "../../app/Owl";
import Icon from "../../ui/Icon";
import ThreatChip from "../../ui/ThreatChip";
import type { HandleProps } from "../../ui/useDrag";
import Working from "../../ui/Working";
import { DOING } from "../following";
import { usePlacePart, usePlaceActions } from "./usePlace";

export default function Glance({ swipe }: { swipe?: HandleProps }) {
  const item = usePlacePart((place) => place.item);
  const { showPanel } = usePlaceActions();
  if (!item) return null;
  return (
    <div className="scene-glance">
      <button type="button" className="glance" {...swipe} onClick={() => showPanel(true)}>
        <ThreatChip threat={item.threat} />
        <Owl mood={item.ended === null || item.doing ? "searching" : item.threat === null ? "puzzled" : "awake"} />
        <p>{item.summary || "The AI has not looked at this incident."}</p>
        <span className="glance-more">
          Details
          <Icon name="chevron-right" />
        </span>
        {item.doing && <Working label={DOING[item.doing.what]} />}
      </button>
    </div>
  );
}
