import { clock, dayName } from "../../app/times";
import CauseLines from "../../ui/CauseLines";
import { IconButton } from "../../ui/Button";
import Segments from "../../ui/Segments";
import { KINDS } from "../checks";
import { GRID } from "../address";
import { openPath } from "../history";
import { usePlace, usePlaceActions } from "./usePlace";

export default function Timeline() {
  const { incidents, kind, item } = usePlace();
  const { choose, filterBy } = usePlaceActions();
  return (
    <section className="scene-timeline" aria-label="Timeline">
      <header>
        <h2>{item && dayName(item.started)}</h2>
        <Segments label="Show" options={KINDS} value={kind} onChange={filterBy} />
        <IconButton icon="grid" label="Show as grid" kind="flat" onClick={() => openPath(GRID)} />
      </header>
      <ul>
        {incidents.map((one) => (
          <li key={one.id}>
            <button type="button" aria-current={one.id === item?.id ? "true" : undefined} onClick={() => choose(one.id)}>
              <span className="number">{clock(one.started)}</span>
              <b>{one.title}</b>
              <CauseLines item={one} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
