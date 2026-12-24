import "./scene.css";
import "./stage.css";
import "./timeline.css";
import { useEffect } from "react";
import type { IncidentItem } from "../../app/api";
import { useAccess } from "../access";
import { GRID, incidentAddress, reportAddress } from "../address";
import { causeOf } from "../cause";
import Details from "../details/Details";
import Report from "../details/Report";
import { goBackTo, openPath, useVisit } from "../history";
import TodayIncidents from "../Incidents";
import { useKeys } from "../keys";
import { useLayout } from "../layout";
import { useSaved } from "../saved";
import { useTitle } from "../title";
import Today from "../Today";
import State, { Loading } from "../../ui/State";
import Cameras from "./Cameras";
import Controls from "./Controls";
import Frames from "./Frames";
import Glance from "./Glance";
import { TIMELINE_READY } from "./ready";
import { useRoom } from "./room";
import Stage from "./Stage";
import Timeline from "./Timeline";
import Title from "./Title";
import { useAhead } from "./useAhead";
import { usePlacePart, usePlaceActions, usePlaceStore, useReadPlace } from "./usePlace";

export interface IncidentsProps {
  supported: boolean;
}

function useSceneKeys(on: boolean): void {
  const store = usePlaceStore();
  const { choose, walk, skip, play, pause } = usePlaceActions();
  const clip = usePlacePart((place) => place.clip !== null);
  const end = (at: number) => () => {
    const one = store.now().incidents.at(at);
    if (one) choose(one.id);
  };
  useKeys({ ArrowLeft: () => walk(-1), ArrowRight: () => walk(1), " ": () => (store.now().playing ? pause : play)(), Home: end(0), End: end(-1) }, { on: on && !clip });
  useKeys({ ArrowUp: () => skip("newer"), ArrowDown: () => skip("older") }, { on });
}

function Scene({ item, error }: { item: IncidentItem; error: string | null }) {
  const linked = useAccess() === "incident";
  const { report } = useVisit();
  const { layout } = useLayout();
  const detail = usePlacePart((place) => place.detail);
  const cameras = usePlacePart((place) => place.cameras.length);
  const panel = usePlacePart((place) => place.panel);
  const { scene, inline } = useRoom({
    key: `${item.id} ${item.title.length} ${causeOf(item).later.length}`,
    cameras,
    glance: (now, rail) => !linked && (now !== "side" || rail !== "left"),
  });
  useAhead();
  useSceneKeys(!report);
  const open = panel || linked;
  return (
    <div ref={scene} className={["scene", open && "has-details", linked && "is-linked"].filter(Boolean).join(" ")}>
      {!linked && <Timeline />}
      <div className="scene-stage">
        <Title item={item} />
        <Stage />
        <Controls />
        <Cameras />
        {open && !linked && layout === "desk" && <Frames />}
        {!linked && <Glance />}
        {report && <Report detail={detail} onClose={() => goBackTo(incidentAddress(item.id))} />}
      </div>
      <Details item={item} detail={detail} error={error} inline={inline} onReport={() => openPath(reportAddress(item.id))} />
    </div>
  );
}

function View({ supported }: IncidentsProps) {
  const { turn } = useVisit();
  const { items, error: unlisted } = useSaved();
  const item = usePlacePart((place) => place.item);
  const { begin } = usePlaceActions();
  const { error } = useReadPlace();
  const known = usePlacePart(({ incidents }) => incidents.length > 0);
  useEffect(() => {
    if (known) begin();
  }, [begin, known, turn]);
  useTitle(item?.title ?? "Incidents");
  useKeys({ g: () => openPath(GRID) });
  if (item) return <Scene item={item} error={error} />;
  const lost = error ?? unlisted;
  if (lost) return <State mood="puzzled" title={lost} alert />;
  if (supported && items?.length !== 0) return <Loading />;
  return <State mood={supported ? "awake" : "puzzled"} title={supported ? "Nothing has happened yet" : "Incidents need Ruru’s Ubuntu .deb"} />;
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
