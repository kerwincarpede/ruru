import type { IncidentDetail } from "../../app/api";
import Button from "../../ui/Button";
import { clipsOf } from "../incidentData";
import { usePlaceActions, usePlacePart } from "./usePlace";

export default function PlayAll({ detail, className, onShown }: { detail: IncidentDetail; className?: string; onShown?: () => void }) {
  const clips = clipsOf(detail);
  const single = clips.length === 1;
  const playing = usePlacePart(({ item, clip, through }) => item?.id === detail.id && clip !== null && (through || single));
  const { jump, showClip } = usePlaceActions();
  const toggle = () => {
    if (playing) return showClip(null);
    const { at, camera } = detail.events[clips[0]];
    jump(at, camera);
    showClip(clips[0], !single);
    onShown?.();
  };
  return (
    <Button kind={playing ? "plain" : "main"} icon={playing ? "close" : "play"} className={className} pressed={playing} onClick={toggle}>
      {playing ? "Stop" : single ? "Play clip" : `Play all ${clips.length}\u00a0clips`}
    </Button>
  );
}
