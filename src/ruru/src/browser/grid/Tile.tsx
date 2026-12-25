import "./tile.css";
import type { IncidentItem } from "../../app/api";
import { causeOf, rang } from "../cause";
import CauseLines from "../../ui/CauseLines";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import Picture from "../../ui/Picture";
import ThreatChip, { LiveTag } from "../../ui/ThreatChip";
import Working from "../../ui/Working";
import { incidentAddress } from "../address";
import { live, toCheck } from "../checks";
import { DOING } from "../following";
import { when } from "../home/front";
import { marked, pictureAddress, waits } from "../incidentData";
import PageLink from "../PageLink";

export function Dot({ item }: { item: IncidentItem }) {
  if (!waits(item)) return null;
  return (
    <i className={toCheck(item) ? "incident-dot is-now" : "incident-dot"}>
      <span className="visually-hidden">{toCheck(item) ? "To check" : "Can wait"}</span>
    </i>
  );
}

export function Sought({ text, sought }: { text: string; sought: string }) {
  return marked(text, sought).map((part, index) => (part.found ? <mark key={index}>{part.text}</mark> : part.text));
}

export function Origin({ item }: { item: IncidentItem }) {
  const { cameras, recent } = item;
  const { alarm, words, later } = causeOf(item);
  const several = cameras.length > 1 && later.length === 0;
  return (
    <>
      {recent && <Icon name="report" />}
      {!alarm && <span className="incident-origin">{several && !recent ? `${cameras.length} cameras` : <Name>{words}</Name>}</span>}
      <CauseLines item={item} alarmsOnly />
    </>
  );
}

interface TileProps {
  item: IncidentItem;
  now: number;
  bare?: boolean;
  sought?: string;
}

export default function Tile({ item, now, bare = false, sought = "" }: TileProps) {
  const pictures = item.moments.length;
  const quiet = bare && item.threat === "none";
  return (
    <PageLink to={incidentAddress(item.id)} incident={item.id} className="incident-tile">
      <Picture src={item.picture && pictureAddress(item.id, item.picture)} className="incident-tile-picture">
        {live(item) ? <LiveTag alarm={rang(item)} /> : !quiet && <ThreatChip threat={item.threat} />}
        {!bare && pictures > 0 && (
          <span className="incident-tile-count number">
            <Icon name="picture" />
            {pictures}
            <span className="visually-hidden"> pictures</span>
          </span>
        )}
        {item.doing && <Working label={DOING[item.doing.what]} />}
      </Picture>
      <b className="incident-tile-title">
        <Sought text={item.title} sought={sought} />
      </b>
      <span className="incident-tile-about">
        <Dot item={item} />
        <span className="incident-tile-when number">{when(item.started, now)}</span>
        <Origin item={item} />
      </span>
    </PageLink>
  );
}
