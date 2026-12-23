import { exactClock } from "../../app/times";
import { IconButton } from "../../ui/Button";
import { useKeys } from "../keys";
import { usePlace, usePlaceActions } from "./usePlace";

export default function Controls() {
  const { index, moments, newer, older, playing, time } = usePlace();
  const { walk, skip, play, pause } = usePlaceActions();
  const toggle = playing ? pause : play;
  useKeys({ ArrowLeft: () => walk(-1), ArrowRight: () => walk(1), " ": toggle });
  return (
    <div className="scene-controls" role="group" aria-label="Playback">
      <IconButton icon="skip-back" label="Older incident" disabled={!older} onClick={() => skip("older")} />
      <IconButton icon="chevron-left" label="Earlier moment" disabled={index === 0 && !older} onClick={() => walk(-1)} />
      <IconButton icon={playing ? "pause" : "play"} label={playing ? "Pause" : "Play"} disabled={moments.length < 2} onClick={toggle} />
      <IconButton icon="chevron-right" label="Later moment" disabled={index >= moments.length - 1 && !newer} onClick={() => walk(1)} />
      <IconButton icon="skip-forward" label="Newer incident" disabled={!newer} onClick={() => skip("newer")} />
      <span className="number">{time !== null && exactClock(time)}</span>
    </div>
  );
}
