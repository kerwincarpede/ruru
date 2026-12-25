import type { ReactNode } from "react";
import { clock, dayName } from "../../app/times";
import type { IncidentItem } from "../../app/api";
import AnswerButtons from "../../ui/AnswerButtons";
import Button, { IconButton } from "../../ui/Button";
import CauseLines from "../../ui/CauseLines";
import ThreatChip, { LiveTag } from "../../ui/ThreatChip";
import type { HandleProps } from "../../ui/useDrag";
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

export interface OpenDetails extends HandleProps {
  onClick: () => void;
}

export function Words({ item, open }: { item: IncidentItem; open?: OpenDetails }) {
  const cameras = usePlacePart((place) => place.cameras.length);
  return (
    <div className="title-words" {...open}>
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
  );
}

export interface TimelineToggle {
  open: boolean;
  onToggle: () => void;
}

function Moves({ open, onToggle }: TimelineToggle) {
  const newer = usePlacePart((place) => place.newer !== null);
  const older = usePlacePart((place) => place.older !== null);
  const { skip } = usePlaceActions();
  return (
    <div className="title-moves">
      <IconButton icon="list" label="Timeline" pressed={open} onClick={onToggle} />
      <Button icon="chevron-left" disabled={!older} onClick={() => skip("older")}>
        <span>
          Older<span className="visually-hidden"> incident</span>
        </span>
      </Button>
      <Button iconAfter="chevron-right" disabled={!newer} onClick={() => skip("newer")}>
        <span>
          Newer<span className="visually-hidden"> incident</span>
        </span>
      </Button>
    </div>
  );
}

export default function Title({ item, timeline, children }: { item: IncidentItem; timeline?: TimelineToggle; children?: ReactNode }) {
  const linked = useAccess() === "incident";
  const now = useAnswered(item);
  const { reply, question } = useReply(now);
  const panel = usePlacePart((place) => place.panel);
  const { showPanel } = usePlaceActions();
  const { layout } = useLayout();
  return (
    <header className="title">
      {children}
      <div className="title-actions">
        {timeline && <Moves {...timeline} />}
        <AnswerButtons answer={now.response} onAnswer={reply} />
        {question}
        {!linked && !timeline && <IconButton className="title-activity" icon="activity" label="Activity" hint="Activity (A)" onClick={() => openPath(activityAddress(item.id))} />}
        <IconButton className="title-details" icon="panel" label="Details" hint="Details (D)" pressed={panel} onClick={() => showPanel(!panel)} />
        {!linked && layout === "desk" && <More key={item.id} item={item} />}
      </div>
    </header>
  );
}
