import { clock, dayName } from "../../app/times";
import type { IncidentItem } from "../../app/api";
import AnswerButtons from "../../ui/AnswerButtons";
import { IconButton } from "../../ui/Button";
import CauseLines from "../../ui/CauseLines";
import ThreatChip, { LiveTag } from "../../ui/ThreatChip";
import { useAccess } from "../access";
import { activityAddress } from "../address";
import { rang } from "../cause";
import { live } from "../checks";
import More from "../details/More";
import { openPath } from "../history";
import { useLayout } from "../layout";
import { useAnswered } from "../useAnswer";
import { useReply } from "../useReply";
import { usePlacePart, usePlaceActions } from "./usePlace";

const LONG = 58;

export default function Title({ item }: { item: IncidentItem }) {
  const linked = useAccess() === "incident";
  const now = useAnswered(item);
  const { reply, question } = useReply(now);
  const cameras = usePlacePart((place) => place.cameras.length);
  const panel = usePlacePart((place) => place.panel);
  const { showPanel } = usePlaceActions();
  const { layout } = useLayout();
  return (
    <header className="title">
      <div className="title-words">
        <h1 className={item.title.length > LONG ? "is-long" : undefined}>{item.title}</h1>
        <div className="title-about">
          <CauseLines item={item} named />
          <div className="title-facts">
            <span className="title-when">
              {live(item) && <LiveTag alarm={rang(item)} />}
              <span className="title-time">{`${dayName(item.started)} ${clock(item.started)}`}</span>
              {cameras > 1 && <span className="title-cameras">{cameras} cameras</span>}
            </span>
            <ThreatChip threat={item.threat} />
          </div>
        </div>
      </div>
      <div className="title-actions">
        <AnswerButtons answer={now.response} onAnswer={reply} />
        {question}
        {!linked && <IconButton className="title-activity" icon="activity" label="Activity" hint="Activity (A)" onClick={() => openPath(activityAddress(item.id))} />}
        <IconButton className="title-details" icon="panel" label="Details" hint="Details (D)" pressed={panel} onClick={() => showPanel(!panel)} />
        {!linked && layout === "desk" && <More key={item.id} item={item} />}
      </div>
    </header>
  );
}
