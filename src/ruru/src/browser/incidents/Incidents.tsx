import "./scene.css";
import { useEffect } from "react";
import { incidentAddress, reportAddress } from "../address";
import Details from "../details/Details";
import Report from "../details/Report";
import { goBackTo, openPath, useVisit } from "../history";
import TodayIncidents from "../Incidents";
import { useSaved } from "../saved";
import { useTitle } from "../title";
import Today from "../Today";
import State, { Loading } from "../../ui/State";
import Cameras from "./Cameras";
import Controls from "./Controls";
import { TIMELINE_READY } from "./ready";
import Stage from "./Stage";
import Timeline from "./Timeline";
import { usePlace, usePlaceActions, usePlacePart, useReadPlace } from "./usePlace";

export interface IncidentsProps {
  supported: boolean;
}

function View({ supported }: IncidentsProps) {
  const { report, turn } = useVisit();
  const { items, error: unlisted } = useSaved();
  const { item, detail } = usePlace();
  const { begin } = usePlaceActions();
  const { error } = useReadPlace();
  const known = usePlacePart(({ incidents }) => incidents.length > 0);
  useEffect(() => {
    if (known) begin();
  }, [begin, known, turn]);
  useTitle(item?.title ?? "Incidents");
  if (!item) {
    const lost = error ?? unlisted;
    if (lost) return <State mood="puzzled" title={lost} alert />;
    if (supported && items?.length !== 0) return <Loading />;
    return <State mood={supported ? "awake" : "puzzled"} title={supported ? "Nothing has happened yet" : "Incidents need Ruru’s Ubuntu .deb"} />;
  }
  return (
    <div className="scene">
      <Timeline />
      <div className="scene-stage">
        <Stage />
        <Cameras />
        <Controls />
        {report && <Report detail={detail} onClose={() => goBackTo(incidentAddress(item.id))} />}
      </div>
      <Details item={item} detail={detail} error={error} onReport={() => openPath(reportAddress(item.id))} />
    </div>
  );
}

export default function Incidents({ supported }: IncidentsProps) {
  const { incident } = useVisit();
  if (TIMELINE_READY) return <View supported={supported} />;
  return (
    <Today>
      <TodayIncidents id={incident ?? ""} supported={supported} />
    </Today>
  );
}
