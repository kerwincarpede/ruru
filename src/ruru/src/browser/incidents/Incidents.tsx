import "./scene.css";
import "./stage.css";
import "./timeline.css";
import { useEffect, useMemo } from "react";
import type { IncidentItem } from "../../app/api";
import { useAccess } from "../access";
import { GRID, incidentAddress, reportAddress } from "../address";
import { causeOf } from "../cause";
import Details from "../details/Details";
import Report from "../details/Report";
import { goBackTo, openPath, useVisit } from "../history";
import { useKeys } from "../keys";
import { useLayout } from "../layout";
import { useSaved } from "../saved";
import { useTitle } from "../title";
import State, { Loading } from "../../ui/State";
import Cameras from "./Cameras";
import Clips from "./Clips";
import Controls from "./Controls";
import Frames from "./Frames";
import Glance from "./Glance";
import { useRoom } from "./room";
import Stage from "./Stage";
import Timeline from "./Timeline";
import Title, { Words } from "./Title";
import { useAhead } from "./useAhead";
import { usePlacePart, usePlaceActions, usePlaceStore, useReadPlace } from "./usePlace";

export interface IncidentsProps {
  supported: boolean;
}

function useSceneKeys(on: boolean): void {
  const store = usePlaceStore();
  const { choose, walk, skip, play, pause } = usePlaceActions();
  const clip = usePlacePart((place) => place.clip !== null || place.wall !== null || place.footage !== null);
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
  const { scene, inline, spread } = useRoom({
    key: `${item.id} ${item.title.length} ${causeOf(item).later.length}`,
    cameras,
    linked,
    glance: (now, rail) => !linked && (now !== "side" || rail !== "left"),
  });
  useAhead();
  useSceneKeys(!report);
  const open = panel || linked;
  const gallery = panel && !linked && layout === "desk";
  const head = useMemo(
    () =>
      inline && (
        <>
          <Words item={item} />
          <Cameras />
        </>
      ),
    [inline, item],
  );
  return (
    <div ref={scene} className={["scene", open && "has-details", linked && "is-linked"].filter(Boolean).join(" ")}>
      {!linked && <Timeline />}
      <div className="scene-stage">
        <Title item={item}>{!inline && <Words item={item} />}</Title>
        <Stage />
        <Controls />
        {!inline && <Cameras />}
        {gallery ? (
          <div className="scene-more">
            <Clips gallery />
            <Frames />
          </div>
        ) : (
          <Clips />
        )}
        {!linked && <Glance />}
        {report && <Report detail={detail} onClose={() => goBackTo(incidentAddress(item.id))} />}
      </div>
      <Details item={item} detail={detail} error={error} head={head} spread={spread} onReport={() => openPath(reportAddress(item.id))} />
    </div>
  );
}

export default function Incidents({ supported }: IncidentsProps) {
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
