import "./alarm.css";
import { useRef } from "react";
import type { IncidentItem } from "../../app/api";
import Owl from "../../app/Owl";
import { cameraLabel } from "../../app/frigate";
import { clock, exactClock } from "../../app/times";
import { buttonClass } from "../../ui/buttonClass";
import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import Picture, { PictureLabel } from "../../ui/Picture";
import ThreatChip from "../../ui/ThreatChip";
import Working from "../../ui/Working";
import { incidentAddress } from "../address";
import { rang } from "../cause";
import { useDetail } from "../details";
import { DOING } from "../following";
import { useNow } from "../hooks";
import { pictureAddress } from "../incidentData";
import { usePlaceActions } from "../incidents/usePlace";
import PageLink from "../PageLink";
import { happened, heard, shotsOf, sinceThen, type Shot } from "./front";
import Reply from "./Reply";
import { useWhole } from "./useWhole";

function Since({ at }: { at: number }) {
  const now = useNow(true);
  return <span className="number">{sinceThen(now - at)}</span>;
}

function Strip({ item, shots }: { item: IncidentItem; shots: Shot[] }) {
  const { show } = usePlaceActions();
  return (
    <ul className="alarm-strip" aria-label="Earlier pictures">
      {shots.map(({ token, camera, at }) => (
        <li key={`${camera} ${at}`}>
          <button type="button" aria-label={`${cameraLabel(camera)}, ${exactClock(at)}`} onClick={() => show(item.id, { at, camera })}>
            <Picture eager src={token && pictureAddress(item.id, token)} />
            <span className="alarm-strip-when number">{clock(at)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

interface AlarmProps {
  item: IncidentItem;
  others: IncidentItem[];
  watching: boolean;
  children?: React.ReactNode;
}

export default function Alarm({ item, others, watching, children }: AlarmProps) {
  const { detail } = useDetail(item.id);
  const { newest, earlier } = shotsOf(item, detail);
  const { title, about, since, alarm } = heard(item);
  const events = happened(item, detail);
  const to = incidentAddress(item.id);
  const token = newest?.token ?? item.picture;
  const waiting = !token && (item.doing?.what === "pictures" ? "Getting the first picture" : "No picture yet");
  const page = useRef<HTMLDivElement>(null);
  useWhole(page);
  return (
    <div ref={page} className={alarm ? "alarm" : "alarm is-calm"} data-incident={item.id}>
      <div className="alarm-top">
        <header className="alarm-head">
          <span className="alarm-icon">
            <Icon name={alarm ? "siren" : "camera"} />
          </span>
          <p>
            <b>{alarm ? "The alarm went off" : "Happening now"}</b>
            <Since at={since} />
          </p>
        </header>
        <div className="alarm-what">
          <h1 id="home" tabIndex={-1}>
            <Name>{title}</Name>
          </h1>
          {about && <p>{about}</p>}
        </div>
        <PageLink extra to={to} className="alarm-picture">
          <Picture eager src={token && pictureAddress(item.id, token)}>
            {waiting && <span className="alarm-none">{waiting}</span>}
            {newest?.token && (
              <>
                <PictureLabel>
                  <Icon name="camera" />
                  <Name>{cameraLabel(newest.camera)}</Name>
                </PictureLabel>
                <PictureLabel side="right">
                  <span className="number">{exactClock(newest.at)}</span>
                </PictureLabel>
              </>
            )}
          </Picture>
        </PageLink>
        {earlier.length > 0 && <Strip item={item} shots={earlier} />}
        <div className="alarm-ai">
          <Owl mood={watching ? "searching" : "puzzled"} />
          <div>
            <ThreatChip threat={item.threat} />
            <p>{!watching ? "Not watching" : item.doing ? DOING[item.doing.what] : "Watching"}</p>
          </div>
          {watching && item.doing && <Working />}
        </div>
      </div>
      <div className="alarm-more">
        {others.length > 0 && (
          <ul className="alarm-others" aria-label="Also happening now">
            {others.map((other) => (
              <li key={other.id}>
                <PageLink to={incidentAddress(other.id)} incident={other.id} className={rang(other) ? "home-problem is-rung" : "home-problem is-live"}>
                  <Icon name={rang(other) ? "siren" : "camera"} />
                  <span>
                    <b>Also now</b> {other.title}
                  </span>
                  <Icon name="chevron-right" />
                </PageLink>
              </li>
            ))}
          </ul>
        )}
        {children}
        <ul className="alarm-events" aria-label="What happened">
          {events.map(({ at, what, where, now, alarm: rung }) => (
            <li key={`${at} ${what} ${where}`} className={rung ? "is-alarm" : undefined}>
              <span className="number">{exactClock(at)}</span>
              <span>
                <b>{what}</b> {where}
              </span>
              {now && <em>Now</em>}
            </li>
          ))}
        </ul>
      </div>
      <div className="alarm-answer">
        <PageLink to={to} className={buttonClass("main")}>
          Open
          <Icon name="chevron-right" />
        </PageLink>
        <Reply key={item.id} item={item} />
      </div>
    </div>
  );
}
