import type { IncidentItem } from "../../app/api";
import { cameraLabel } from "../../app/frigate";
import { buttonClass } from "../../ui/buttonClass";
import CauseLines from "../../ui/CauseLines";
import Picture from "../../ui/Picture";
import ThreatChip from "../../ui/ThreatChip";
import Working, { WorkingDot } from "../../ui/Working";
import { incidentAddress } from "../address";
import { DOING } from "../following";
import { pictureAddress } from "../incidentData";
import PageLink from "../PageLink";
import { when } from "./front";
import Reply from "./Reply";

interface FocusProps {
  item: IncidentItem;
  asks: boolean;
  now: number;
  onAnswered: () => void;
}

export default function Focus({ item, asks, now, onAnswered }: FocusProps) {
  const to = incidentAddress(item.id);
  const { cameras, doing } = item;
  const where = cameras.length > 1 ? `${cameras.length} cameras` : cameras.map(cameraLabel).join();
  return (
    <section className="home-focus" aria-labelledby="focus" data-incident={item.id}>
      <PageLink extra to={to} className="home-focus-picture">
        <Picture eager src={item.picture && pictureAddress(item.id, item.picture)}>{doing && <Working />}</Picture>
      </PageLink>
      <div className="home-focus-text">
        <div className="home-focus-words">
          <p className="home-focus-tags">
            <ThreatChip threat={item.threat} />
            {doing && (
              <span>
                <WorkingDot />
                {DOING[doing.what]}
              </span>
            )}
          </p>
          <h2 id="focus" tabIndex={-1}>
            {item.title}
          </h2>
          <CauseLines item={item} alarmsOnly />
          <p className="home-focus-when number">{[when(item.started, now), where].filter(Boolean).join(", ")}</p>
        </div>
        <div className="home-focus-answer">
          <PageLink to={to} className={buttonClass("main")}>
            {asks ? "Look at it" : "Look back"}
          </PageLink>
          {asks && <Reply key={item.id} item={item} onAnswered={onAnswered} />}
        </div>
      </div>
    </section>
  );
}
