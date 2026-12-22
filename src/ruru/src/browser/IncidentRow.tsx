import type { IncidentItem } from "../app/api";
import { incidentAddress } from "./address";
import { cameraNames, pictureAddress, waits } from "./incidentData";
import PageLink from "./PageLink";
import { Answered, Busy, ItemThreat } from "./Threat";
import { clock, dayName, lasting } from "./times";

/** An incident's best picture, or that it has none. */
export function Picture({ item, className }: { item: IncidentItem; className: string }) {
  if (!item.picture) return <span className={`${className} is-missing`}>No picture</span>;
  return <img className={className} src={pictureAddress(item.id, item.picture)} alt="" loading="lazy" />;
}

interface IncidentRowProps {
  item: IncidentItem;
  lit: boolean;
  /** Not under a heading with its day. */
  dated?: boolean;
}

/** One incident in a list. */
export default function IncidentRow({ item, lit, dated = false }: IncidentRowProps) {
  const going = item.ended === null;
  const classes = ["item", waits(item) && "is-open", going && "is-going", lit && "is-lit"].filter(Boolean).join(" ");
  const day = dated && dayName(item.started) !== "Today" ? dayName(item.started) : "";
  return (
    <li>
      <PageLink to={incidentAddress(item.id)} className={classes} incident={item.id}>
        <span className="item-time">
          <b>{clock(item.started)}</b> <small>{going ? "Happening now" : day || lasting((item.ended ?? 0) - item.started)}</small>
        </span>
        <Picture item={item} className="item-picture" />
        <span className="item-about">
          <b>{item.title}</b>
          {item.summary && <span className="item-summary">{item.summary}</span>}
          <small>{cameraNames(item.cameras) || "No camera"}</small>
        </span>
        <span className="item-tags">
          <ItemThreat item={item} />
          <Answered item={item} />
          <Busy item={item} />
        </span>
      </PageLink>
    </li>
  );
}
