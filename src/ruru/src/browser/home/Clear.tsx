import "./clear.css";
import { useState } from "react";
import type { IncidentItem } from "../../app/api";
import Button from "../../ui/Button";
import Icon from "../../ui/Icon";
import Picture from "../../ui/Picture";
import Question from "../../ui/Question";
import ThreatChip from "../../ui/ThreatChip";
import { gesture } from "../gaze";
import { pictureAddress } from "../incidentData";
import { useAnswer } from "../useAnswer";
import { when } from "./front";
import { useMinute } from "./useMinute";

interface AskProps {
  items: IncidentItem[];
  onClose: () => void;
  onCleared: () => void;
}

function Ask({ items, onClose, onCleared }: AskProps) {
  const answer = useAnswer();
  const [ids] = useState(() => new Set(items.map(({ id }) => id)));
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const listed = items.filter(({ id }) => ids.has(id));
  const chosen = listed.filter(({ id }) => !left.has(id));
  const turn = (id: string) => {
    const next = new Set(left);
    if (!next.delete(id)) next.add(id);
    setLeft(next);
  };
  const now = useMinute();
  return (
    <Question
      title={listed.length === 1 ? "One can wait" : `${listed.length} can wait`}
      about={`The AI saw no harm in ${listed.length === 1 ? "it" : "these"}. Leave out any you want to look at.`}
      yes={chosen.length === 0 ? "None chosen" : `Mark ${chosen.length === listed.length && chosen.length > 1 ? "all " : ""}${chosen.length} fine`}
      icon="check"
      disabled={chosen.length === 0}
      onNo={onClose}
      onYes={() => {
        onClose();
        if (!answer(chosen, "dismissed")) return;
        gesture(true);
        onCleared();
      }}
    >
      <ul className="clear-list">
        {listed.map((item) => (
          <li key={item.id}>
            <button type="button" role="checkbox" aria-checked={!left.has(item.id)} className="clear-pick" onClick={() => turn(item.id)}>
              <span className="clear-tick">
                <Icon name="check" />
              </span>
              <Picture src={item.picture && pictureAddress(item.id, item.picture)} className="clear-picture" />
              <span className="clear-words">
                <b>{item.title}</b>
                <span className="clear-about number">
                  {when(item.started, now)}
                  {item.threat === "low" && <ThreatChip threat="low" />}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Question>
  );
}

interface ClearProps {
  items: IncidentItem[];
  more: boolean;
  onCleared: () => void;
}

export default function Clear({ items, more, onCleared }: ClearProps) {
  const [asks, setAsks] = useState(false);
  if (items.length === 0 && !asks) return null;
  return (
    <div className="clear">
      <i aria-hidden="true" />
      {items.length} {more && "more "}can wait
      <Button onClick={() => setAsks(true)}>Clear</Button>
      {asks && <Ask items={items} onClose={() => setAsks(false)} onCleared={onCleared} />}
    </div>
  );
}
