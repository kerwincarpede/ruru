import { useMemo } from "react";
import type { IncidentItem } from "../../app/api";
import Icon from "../../ui/Icon";
import { useDrag } from "../../ui/useDrag";
import { dayAddress } from "../address";
import { openPath } from "../history";
import PageLink from "../PageLink";
import { today } from "./front";

const nothing = () => {};

export default function Today({ items, now }: { items: IncidentItem[]; now: number }) {
  const day = useMemo(() => today(items, now), [items, now]);
  const drag = useDrag({ way: "up", onDrag: nothing, onDone: () => openPath(dayAddress()) });
  return (
    <div className="home-today" {...drag}>
      <PageLink to={dayAddress()} className="home-today-link" title="Activity (A)">
        <b>
          <Icon name="activity" />
          Activity
        </b>
        <span className="home-today-day" aria-hidden="true">
          <i />
          {day.marks.map(({ id, at, alarm }) => (
            <u key={id} className={alarm ? "is-alarm" : undefined} style={{ left: `${at}%` }} />
          ))}
          <s style={{ left: `${day.now}%` }} />
        </span>
        <span className="home-today-words number">{day.words}</span>
        <kbd aria-hidden="true">A</kbd>
      </PageLink>
    </div>
  );
}
