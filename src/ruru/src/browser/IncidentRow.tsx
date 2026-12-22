import { useState, type CSSProperties } from "react";
import type { IncidentItem } from "../app/api";
import { cameraLabel } from "../app/frigate";
import { incidentAddress } from "./address";
import Answer from "./QuickAnswer";
import { useAnswers } from "./answers";
import { gesture } from "./gaze";
import Icon from "./Icon";
import { pictureAddress, VERDICTS, waits } from "./incidentData";
import PageLink from "./PageLink";
import { FAR, useSwipe } from "./swipe";
import { Answered, Busy, ItemThreat } from "./Threat";
import { clock, dayName, lasting } from "../app/times";
import { grave } from "./triage";

const short = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

function shortDay(at: number): string {
  const day = dayName(at);
  if (day === "Today") return "";
  return day === "Yesterday" ? day : short.format(at * 1000);
}

export function Picture({ item, className }: { item: IncidentItem; className: string }) {
  if (!item.picture) return <span className={`${className} is-missing`}>No picture</span>;
  return <img className={className} src={pictureAddress(item.id, item.picture)} alt="" loading="lazy" />;
}

function Cameras({ cameras }: { cameras: string[] }) {
  const [first, ...rest] = cameras.map(cameraLabel);
  if (!first) return <small>No camera</small>;
  return (
    <small className="item-cameras">
      {rest.length === 0 ? (
        first
      ) : (
        <>
          <span className="item-every">
            {[first, ...rest].map((name, index) => (
              <span key={name}>{index < rest.length ? `${name}, ` : name}</span>
            ))}
          </span>
          <span className="item-first">{`${first} +${rest.length}`}</span>
        </>
      )}
    </small>
  );
}

interface IncidentRowProps {
  item: IncidentItem;
  lit: boolean;
  dated?: boolean;
  together?: boolean;
}

export default function IncidentRow({ item, lit, dated = false, together = false }: IncidentRowProps) {
  const { answers, given } = useAnswers();
  const going = item.ended === null;
  const open = waits(item);
  const [asked, setAsked] = useState(open);
  if (open && !asked) setAsked(true);
  const [asking, setAsking] = useState(false);
  const { by, swipe } = useSwipe(open && !asking && !given.has(item.id), () => {
    if (grave(item)) setAsking(true);
    else if (answers.give([item], "dismissed", together)) gesture(true);
  });
  const day = dated ? shortDay(item.started) : "";
  const classes = ["item", `is-${item.threat ?? "unknown"}`, open && "is-open", asked && "is-asked", going && "is-going", day && "is-dated", lit && "is-lit", by > 0 && "is-swiped", by >= FAR && "is-far"].filter(Boolean).join(" ");
  return (
    <li className={classes} style={by > 0 ? ({ "--by": `${by}px` } as CSSProperties) : undefined} data-incident={item.id} {...swipe}>
      {by > 0 && (
        <span className="item-under" aria-hidden="true">
          <Icon name="tick" />
          {VERDICTS.dismissed}
          {grave(item) && "?"}
        </span>
      )}
      <PageLink to={incidentAddress(item.id)} className="item-link" incident={item.id}>
        <Picture item={item} className="item-picture" />
        <span className="item-about">
          <b>{item.title}</b>
          {item.summary && <span className="item-summary">{item.summary}</span>}
        </span>
        <span className="item-meta">
          <span className="item-time">
            {day && <small>{day} </small>}
            <b>{clock(item.started)}</b> {!going && <small className="item-length">{lasting((item.ended ?? 0) - item.started)}</small>}
          </span>
          <span className="item-tags">
            {going && <span className="now">Happening now</span>}
            <ItemThreat item={item} />
            <Busy item={item} />
            {!asked && <Answered item={item} />}
            <Cameras cameras={item.cameras} />
          </span>
        </span>
      </PageLink>
      {asked && <Answer item={item} asking={asking} onAsking={setAsking} together={together} />}
    </li>
  );
}
