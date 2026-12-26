import "./scene.css";
import "./stage.css";
import "./timeline.css";
import "./drawers.css";
import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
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
import { useDrag } from "../../ui/useDrag";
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

const PULLED = 24;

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
  const { layout, drawers: fits } = useLayout();
  const drawers = fits && !linked;
  const { showPanel, pause } = usePlaceActions();
  useEffect(() => {
    if (report) pause();
  }, [report, pause]);
  const detail = usePlacePart((place) => place.detail);
  const cameras = usePlacePart((place) => place.cameras.length);
  const panel = usePlacePart((place) => place.panel);
  const film = usePlacePart((place) => place.footage !== null);
  const swipe = useDrag({ way: "left", onDrag: (by) => by !== null && by > PULLED && showPanel(true), onDone: () => showPanel(true) });
  const [listed, setListed] = useState(false);
  if (listed && (panel || !drawers)) setListed(false);
  const list = (open: boolean) => {
    if (open) showPanel(false);
    setListed(open);
  };
  const { scene, inline, spread } = useRoom({
    drawers,
    key: `${item.id} ${item.title.length} ${causeOf(item).later.length}`,
    cameras,
    linked,
    glance: (now, rail) => !linked && (now !== "side" || rail !== "left"),
  });
  const back = useDrag({ way: "right", onDrag: (by) => by !== null && by > PULLED && !panel && setListed(true), onDone: () => (panel ? showPanel(false) : setListed(true)) });
  const pull = (by: number | null) => {
    scene.current?.toggleAttribute("data-pulled", by !== null);
    scene.current?.style.setProperty("--timeline-moved", `${-(by ?? 0)}px`);
  };
  const away = useDrag({ way: "left", onDrag: pull, onDone: () => setListed(false) });
  useKeys({ Escape: () => setListed(false) }, { on: listed });
  const both = {
    onPointerDown: (event: ReactPointerEvent) => {
      swipe.onPointerDown(event);
      back.onPointerDown(event);
    },
  };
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
    <div ref={scene} className={["scene", open && "has-details", linked && "is-linked", drawers && "has-drawers", drawers && listed && "has-timeline", drawers && film && "has-footage", drawers && cameras < 2 && "is-alone"].filter(Boolean).join(" ")}>
      {!linked && <Timeline drawer={drawers} closed={drawers && !listed} swipe={drawers ? away : undefined} onChosen={drawers ? () => setListed(false) : undefined} />}
      {drawers && <div className={listed || panel ? "scene-outside is-on" : "scene-outside"} onClick={() => (panel ? showPanel(false) : setListed(false))} />}
      <div className="scene-stage">
        <Title item={item} timeline={drawers ? { open: listed, onToggle: () => list(!listed) } : undefined}>{!inline && <Words item={item} open={drawers ? { ...both, onClick: () => showPanel(!panel) } : undefined} />}</Title>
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
        {!linked && <Glance swipe={drawers ? both : undefined} />}
        {report && <Report detail={detail} error={error} onClose={(kept) => goBackTo(incidentAddress(item.id), kept)} />}
      </div>
      <Details item={item} detail={detail} error={error} head={head} spread={spread} onReport={() => openPath(reportAddress(item.id))} />
    </div>
  );
}

export default function Incidents({ supported }: IncidentsProps) {
  const linked = useAccess() === "incident";
  const { turn, report } = useVisit();
  const { items, error: unlisted } = useSaved();
  const item = usePlacePart((place) => place.item);
  const { begin } = usePlaceActions();
  const { error } = useReadPlace();
  const known = usePlacePart(({ incidents }) => incidents.length > 0);
  useEffect(() => {
    if (known) begin();
  }, [begin, known, turn]);
  useTitle(item?.title ?? "Incidents");
  useKeys({ g: () => openPath(GRID) }, { on: supported && !linked && !report });
  if (item) return <Scene item={item} error={error} />;
  const lost = error ?? unlisted;
  if (lost) return <State mood="puzzled" title={lost} alert />;
  if (supported && items?.length !== 0) return <Loading />;
  return <State mood={supported ? "awake" : "puzzled"} title={supported ? "Nothing has happened yet" : "Incidents need Ruru’s Ubuntu .deb"} />;
}
