import { useState, type CSSProperties } from "react";
import type { IncidentItem } from "../../app/api";
import { clock, lasting } from "../../app/times";
import AnswerButtons from "../../ui/AnswerButtons";
import Icon from "../../ui/Icon";
import Picture from "../../ui/Picture";
import ThreatChip, { LiveTag } from "../../ui/ThreatChip";
import Working from "../../ui/Working";
import { incidentAddress } from "../address";
import { rang } from "../cause";
import { DOING } from "../following";
import { useReply } from "../useReply";
import { marked, pictureAddress, VERDICTS, waits } from "../incidentData";
import PageLink from "../PageLink";
import { FAR, useSwipe } from "../swipe";
import { grave } from "../triage";
import { Dot, Origin, Sought } from "./Tile";

export default function Row({ item, sought }: { item: IncidentItem; sought: string }) {
  const open = waits(item);
  const [asked, setAsked] = useState(open);
  if (open && !asked) setAsked(true);
  const { reply, question } = useReply(item);
  const { by, swipe } = useSwipe(open && !question, () => reply("dismissed"));
  const told = marked(item.summary, sought).some(({ found }) => found);
  return (
    <>
      <li className={["grid-row", by > 0 && "is-swiped", by >= FAR && "is-far"].filter(Boolean).join(" ")} style={by > 0 ? ({ "--by": `${by}px` } as CSSProperties) : undefined} data-incident={item.id} {...swipe}>
        {by > 0 && (
          <span className="grid-row-under" aria-hidden="true">
            <Icon name="check" />
            {VERDICTS.dismissed}
            {grave(item) && "?"}
          </span>
        )}
        <div className="grid-row-over">
          <PageLink to={incidentAddress(item.id)} incident={item.id} className="grid-row-link">
            <Picture src={item.picture && pictureAddress(item.id, item.picture)} className="grid-row-picture">
              {item.doing && <Working label={DOING[item.doing.what]} />}
            </Picture>
            <span className="grid-row-words">
              <b>
                <Sought text={item.title} sought={sought} />
              </b>
              <span className="grid-row-about">
                <Dot item={item} />
                <span className="number">
                  {clock(item.started)}
                  {item.ended !== null && item.ended > item.started && <span className="grid-row-long">, {lasting(item.ended - item.started)}</span>}
                </span>
                <Origin item={item} />
              </span>
              {told && (
                <span className="grid-row-told">
                  <Sought text={item.summary} sought={sought} />
                </span>
              )}
            </span>
            <span className="grid-row-threat">
              {item.ended === null && <LiveTag alarm={rang(item)} />}
              <ThreatChip threat={item.threat} />
            </span>
          </PageLink>
          {asked ? (
            <AnswerButtons answer={item.response} onAnswer={reply} />
          ) : (
            item.response && <span className={`grid-row-answer is-${item.response}`}>{VERDICTS[item.response]}</span>
          )}
        </div>
      </li>
      {question}
    </>
  );
}
