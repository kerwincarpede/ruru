import type { IncidentDetail } from "../../app/api";
import Button from "../../ui/Button";
import { clipsOf } from "../incidentData";
import { usePlaceActions, usePlacePart } from "./usePlace";

export default function PlayAll({ detail, className, onShown }: { detail: IncidentDetail; className?: string; onShown?: () => void }) {
  const clips = clipsOf(detail);
  const single = clips.length === 1;
  const playing = usePlacePart(({ item, clip, wall }) => item?.id === detail.id && (wall !== null || (single && clip !== null)));
  const { visit, showClip, showWall } = usePlaceActions();
  const toggle = () => {
    const show = single ? showClip : showWall;
    if (playing) return show(null);
    const first = detail.events[clips[0]];
    visit(first.at, first.camera);
    show(first);
    onShown?.();
  };
  return (
    <Button kind={playing ? "plain" : "main"} icon={playing ? "close" : "play"} className={className} pressed={playing} onClick={toggle}>
      {playing ? "Stop" : single ? "Play clip" : `Play all ${clips.length}\u00a0clips`}
    </Button>
  );
}
