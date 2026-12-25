import { exactClock } from "../../app/times";
import Icon, { type IconName } from "../../ui/Icon";
import { toggleFullScreen } from "./fullScreen";
import Track from "./Track";
import { usePlace, usePlaceActions } from "./usePlace";

interface PressProps {
  icon: IconName;
  label: string;
  hint: string;
  className?: string;
  disabled?: boolean;
  onPress: () => void;
}

function Press({ icon, label, hint, className = "", disabled = false, onPress }: PressProps) {
  return (
    <button type="button" className={`controls-press ${className}`.trim()} aria-label={label} title={`${label} (${hint})`} disabled={disabled} onClick={onPress}>
      <Icon name={icon} />
    </button>
  );
}

export default function Controls() {
  const { incidents, index, moments, newer, older, playing, time, live, following, shot, item, detail, footage } = usePlace();
  const { step, skip, play, pause, watch, showPictures } = usePlaceActions();
  const toggle = playing ? pause : play;
  const alone = incidents.length < 2;
  return (
    <div className="scene-controls controls" role="group" aria-label="Playback">
      {!alone && <Press className="controls-skip" icon="skip-back" label="Newer incident" hint="up" disabled={!newer} onPress={() => skip("newer")} />}
      {!footage && (
        <>
          <Press icon="chevron-left" label="Earlier picture" hint="left" disabled={index === 0} onPress={() => step(-1)} />
          <Press className="controls-play" icon={playing ? "pause" : "play"} label={playing ? "Pause" : "Play"} hint="space" disabled={moments.length < 2} onPress={toggle} />
          <Press icon="chevron-right" label="Later picture" hint="right" disabled={index >= moments.length - 1} onPress={() => step(1)} />
        </>
      )}
      {!alone && <Press className="controls-skip" icon="skip-forward" label="Older incident" hint="down" disabled={!older} onPress={() => skip("older")} />}
      <Track key={item?.id} />
      {!footage && (
        <>
          <span className="number visually-hidden">{time !== null && exactClock(time)}</span>
          <span className={live ? "controls-count is-live" : "controls-count"}>{moments.length > 0 && `${index + 1} / ${moments.length}`}</span>
        </>
      )}
      {detail?.footage && (
        <button type="button" className={footage ? "controls-view is-on" : "controls-view"} aria-label={footage ? "Show the pictures" : "Play the footage"} onClick={footage ? showPictures : () => watch(following || !shot ? undefined : shot)}>
          <Icon name={footage ? "picture" : "play"} />
          <span>{footage ? "Pictures" : "Footage"}</span>
        </button>
      )}
      {!footage && <Press className="controls-full" icon="full-screen" label="Full screen" hint="F" onPress={toggleFullScreen} />}
    </div>
  );
}
