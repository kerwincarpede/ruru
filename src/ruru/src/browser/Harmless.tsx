import { useState } from "react";
import type { IncidentItem } from "../app/api";
import Dialog from "../app/Dialog";
import { moment } from "../app/times";
import { useAnswers } from "./answers";
import { gesture } from "./gaze";
import Icon from "./Icon";
import { Picture } from "./IncidentRow";
import { ItemThreat } from "./Threat";
import { clearable, counted } from "./triage";

const PILE = 3;

function Review({ items, onClose, onCleared }: { items: IncidentItem[]; onClose: () => void; onCleared: () => void }) {
  const { answers } = useAnswers();
  const [ids] = useState(() => items.map(({ id }) => id));
  const [left, setLeft] = useState<string[]>([]);
  const listed = items.filter(({ id }) => ids.includes(id));
  const chosen = listed.filter(({ id }) => !left.includes(id));
  return (
    <Dialog title="Were these all fine?" className="harmless-dialog" onClose={onClose}>
      <p className="muted">They are over, and the AI saw no threat or a low one. Untick any you want to look at first.</p>
      <ul className="harmless-list">
        {listed.map((item) => (
          <li key={item.id}>
            <label>
              <input
                type="checkbox"
                checked={!left.includes(item.id)}
                onChange={(event) => setLeft((now) => (event.target.checked ? now.filter((id) => id !== item.id) : [...now, item.id]))}
              />
              <Picture item={item} className="harmless-picture" />
              <span>
                <b>{item.title}</b>
                <small>
                  {moment(item.started)} <ItemThreat item={item} />
                </small>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="harmless-foot">
        <button type="button" className="browser-button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="browser-button is-primary"
          data-autofocus
          disabled={chosen.length === 0}
          onClick={() => {
            if (!answers.give(chosen, "dismissed", true)) return;
            gesture(true);
            onClose();
            onCleared();
          }}
        >
          <Icon name="tick" />
          {chosen.length === 0 ? "None chosen" : `Mark ${chosen.length} all fine`}
        </button>
      </div>
    </Dialog>
  );
}

interface HarmlessProps {
  items: IncidentItem[];
  main?: boolean;
  stay?: boolean;
  onCleared: () => void;
}

export default function Harmless({ items, main = false, stay = false, onCleared }: HarmlessProps) {
  const found = items.filter(clearable);
  const offer = found.length > 1;
  const [offered, setOffered] = useState(offer);
  const [open, setOpen] = useState(false);
  if (offer && !offered) setOffered(true);
  if (!offer && !(stay && offered)) return null;
  const rest = found.length - 1;
  return (
    <section className={`harmless${main ? " is-main" : ""}${offer ? "" : " is-clear"}`} aria-label="Harmless incidents">
      {offer ? (
        <>
          <span className="harmless-pile" aria-hidden="true">
            {found.slice(0, main ? PILE + 1 : PILE).map((item) => (
              <Picture key={item.id} item={item} className="harmless-picture" />
            ))}
          </span>
          <div className="harmless-text">
            <h2>{found.length} look harmless</h2>
            <p className="muted">
              {found[0].title} and {counted(rest, "other")}
            </p>
          </div>
          <button type="button" className={`browser-button${main ? " is-primary" : ""}`} onClick={() => setOpen(true)}>
            {main ? "Review and clear" : "Review"}
          </button>
        </>
      ) : (
        <p className="muted">
          <Icon name="tick" />
          {found.length === 0 ? "The harmless ones are answered." : "1 more looks harmless."}
        </p>
      )}
      {open && <Review items={found} onClose={() => setOpen(false)} onCleared={onCleared} />}
    </section>
  );
}
