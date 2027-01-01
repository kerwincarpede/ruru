import { useState } from "react";
import type { IncidentDetail } from "../app/api";
import type { Session } from "../app/bridge";
import { exactClock } from "../app/times";
import { Access, useAccess } from "../browser/access";
import { incidentAddress, reportAddress } from "../browser/address";
import { useAnnounced } from "../browser/announce";
import { AnswersContext, useAnswering } from "../browser/answers";
import { createDetails, DetailsContext } from "../browser/details";
import Details from "../browser/details/Details";
import { Words } from "../browser/incidents/Title";
import More from "../browser/details/More";
import Report from "../browser/details/Report";
import { goBackTo, openPath, useVisit } from "../browser/history";
import { PlaceContext, useMakePlace, usePlace, usePlaceActions, useReadPlace } from "../browser/incidents/usePlace";
import { Saved } from "../browser/saved";
import Message from "../ui/Message";

function Where() {
  const { shot, clip, wall, time, older } = usePlace();
  const { choose } = usePlaceActions();
  return <output data-testid="where" onClick={() => older && choose(older.id)}>{`${shot?.camera ?? "none"} ${time === null ? "" : exactClock(time)}${clip === null ? "" : ` clip ${clip}`}${wall ? ` wall from ${wall.start.clip.what}, ${wall.start.clip.camera}` : ""}`}</output>;
}

function View({ inline, spread }: { inline?: boolean; spread?: boolean }) {
  const { item, detail } = usePlace();
  const { error } = useReadPlace();
  const visit = useVisit();
  const linked = useAccess() === "incident";
  if (!item) return null;
  return (
    <div className="scene">
      <div className="scene-stage">
        <p data-testid="title">{item.title}</p>
        <button type="button">On the stage</button>
        {!linked && <More item={item} />}
        {visit.report && <Report detail={detail} error={error} onClose={(kept) => goBackTo(incidentAddress(item.id), kept)} />}
      </div>
      <Details item={item} detail={detail} error={error} head={inline && <Words item={item} />} spread={spread} onReport={() => openPath(reportAddress(item.id))} />
    </div>
  );
}

export interface SceneProps {
  read: () => IncidentDetail[];
  ask: (id: string) => Promise<IncidentDetail>;
  access: Session["access"];
  inline?: boolean;
  spread?: boolean;
}

export default function Scene({ read, ask, access, inline, spread }: SceneProps) {
  const visit = useVisit();
  const [details] = useState(() => createDetails(ask));
  const [items] = useState(read);
  const { answers, shown } = useAnswering(items, true, "incidents");
  const place = useMakePlace(access === "incident" ? null : shown, details, visit);
  const said = useAnnounced();
  return (
    <Access value={access}>
      <Saved value={{ items: access === "incident" ? null : shown, error: null }}>
        <AnswersContext value={answers}>
          <DetailsContext value={details}>
            <PlaceContext value={place}>
              <main id="page">
                <View inline={inline} spread={spread} />
              </main>
              <Where />
              <Message />
              <p data-testid="said">{said}</p>
            </PlaceContext>
          </DetailsContext>
        </AnswersContext>
      </Saved>
    </Access>
  );
}
