import "./activity.css";
import { cameraLabel } from "../../app/frigate";
import { clock, dateValue, dayName, exactClock } from "../../app/times";
import { IconButton } from "../../ui/Button";
import type { HandleProps } from "../../ui/useDrag";
import State, { Loading } from "../../ui/State";
import { momentsOf } from "../incidents/place";
import { usePlaceActions } from "../incidents/usePlace";
import { useKnownDetail } from "../details";
import { useNow } from "../hooks";
import { useSaved } from "../saved";
import { useTitle } from "../title";

export interface ActivityProps {
  incident: string | null;
  day: string | null;
  handle: HandleProps;
  onClose: () => void;
}

export default function Activity({ incident, day, handle, onClose }: ActivityProps) {
  const { items } = useSaved();
  const now = useNow(true);
  const { show } = usePlaceActions();
  const detail = useKnownDetail(incident);
  const item = items?.find(({ id }) => id === incident) ?? null;
  const date = day ?? dateValue(now);
  const inside = items?.filter(({ started }) => dateValue(started) === date) ?? [];
  const title = item?.title ?? (incident ? "Activity" : dayName(new Date(`${date}T12:00`).getTime() / 1000));
  const rows = item
    ? momentsOf(item, detail).map(({ at, best }) => ({ key: at, at: exactClock(at), text: cameraLabel(best.camera), go: () => show(item.id, { at }) }))
    : inside.map(({ id, started, title: text }) => ({ key: id, at: clock(started), text, go: () => show(id) }));
  useTitle("Activity", true);
  return (
    <div className="activity">
      <header className="handle" {...handle}>
        <h1>{title}</h1>
        <IconButton icon="close" label="Close Activity" kind="flat" onClick={onClose} />
      </header>
      {!items && <Loading />}
      {items && rows.length === 0 && <State title="Nothing happened" />}
      <ul>
        {rows.map(({ key, at, text, go }) => (
          <li key={key}>
            <button type="button" onClick={go}>
              <span className="number">{at}</span>
              {text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
