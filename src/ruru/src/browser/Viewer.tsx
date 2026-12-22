import { useEffect, useRef, useState, type RefObject } from "react";
import type { IncidentDetail } from "../app/api";
import { fileReady, Gone, SignedOut } from "../app/bridge";
import { cameraLabel } from "../app/frigate";
import Owl from "../app/Owl";
import { message } from "../settings/securityText";
import Icon from "./Icon";
import { clipAddress, pictureAddress } from "./incidentData";
import { exactClock } from "./times";
import type { Play, Watching } from "./watching";

interface ClipProps {
  address: string;
  clip: Play;
  speed: number;
  /** Which it is of several that play one after another. */
  count: string;
  /** Another follows by itself, so there is nothing to press. */
  goesOn: boolean;
  video: RefObject<HTMLVideoElement | null>;
  onPlaying: (playing: boolean) => void;
  onTime: (seconds: number) => void;
  onEnded: () => void;
  onFailed: () => void;
}

/** An event's recording, over the picture until Frigate has given it. */
function Clip({ address, clip, speed, count, goesOn, video, onPlaying, onTime, onEnded, onFailed }: ClipProps) {
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<{ text: string; gone?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const failed = useRef(onFailed);
  useEffect(() => {
    failed.current = onFailed;
  });
  useEffect(() => {
    const asked = new AbortController();
    fileReady(address, asked.signal).then(
      () => setReady(true),
      (error: unknown) => {
        if (asked.signal.aborted || error instanceof SignedOut) return;
        setFailure({ text: message(error), gone: error instanceof Gone });
        failed.current();
      },
    );
    return () => asked.abort();
  }, [address, attempt]);

  if (failure) {
    return (
      <div className="screen-message is-failed">
        <p role="alert">
          {count}
          {failure.text}
        </p>
        {!failure.gone && !goesOn && (
          <button
            type="button"
            className="browser-button"
            onClick={() => {
              setReady(false);
              setFailure(null);
              setAttempt((now) => now + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  if (!ready) {
    return (
      <div className="screen-message">
        <p role="status">{count}Getting the clip from Frigate…</p>
      </div>
    );
  }
  return (
    <video
      ref={video}
      src={address}
      aria-label={`Clip from ${cameraLabel(clip.event.camera)}`}
      controls
      autoPlay
      muted
      playsInline
      onLoadedMetadata={(event) => {
        event.currentTarget.playbackRate = speed;
        if (clip.start > 0) event.currentTarget.currentTime = clip.start;
      }}
      onPlay={() => onPlaying(true)}
      onPause={() => onPlaying(false)}
      onTimeUpdate={(event) => onTime(event.currentTarget.currentTime)}
      onEnded={onEnded}
      onError={() => {
        setFailure({ text: "This browser can’t play the clip." });
        onFailed();
      }}
    />
  );
}

interface ViewerProps {
  incident: IncidentDetail;
  watching: Watching;
  /** More pictures are on their way. */
  coming: boolean;
}

/** The picture or the clip of the moment. */
export default function Viewer({ incident, watching, coming }: ViewerProps) {
  const { picture, clip, fresh, through } = watching;
  const screen = useRef<HTMLDivElement>(null);
  const number = picture ? incident.pictures.indexOf(picture) + 1 : 0;
  const newest = incident.pictures[incident.pictures.length - 1];
  const address = clip && clipAddress(incident.id, clip.event, clip.play);
  return (
    <div className="screen" ref={screen}>
      {picture ? (
        // The key lets a new picture appear by itself while the page follows along.
        <img key={coming && watching.look.following ? picture.token : "picture"} className={coming && watching.look.following ? "is-developing" : undefined} src={pictureAddress(incident.id, picture.token)} alt={`Picture ${number}, ${cameraLabel(picture.camera)}, ${exactClock(picture.at)}`} />
      ) : (
        <div className="screen-blank">
          <Owl mood={coming ? "searching" : "puzzled"} />
          <p>{coming ? "Getting the first picture…" : "There is no picture."}</p>
        </div>
      )}
      {clip && address && (
        <Clip
          key={`${clip.turn} ${address}`}
          address={address}
          clip={clip}
          speed={watching.speed}
          count={through ? `Clip ${through.place + 1} of ${through.of}. ` : ""}
          goesOn={through !== null}
          video={watching.video}
          onPlaying={watching.onPlaying}
          onTime={watching.onTime}
          onEnded={watching.onEnded}
          onFailed={watching.onFailed}
        />
      )}
      {picture && !clip && document.fullscreenEnabled && (
        <button
          type="button"
          className="screen-full"
          aria-label="Full screen"
          onClick={() => {
            const done = document.fullscreenElement ? document.exitFullscreen() : screen.current?.requestFullscreen();
            // The browser can refuse, which leaves the page as it was.
            done?.catch(() => {});
          }}
        >
          <Icon name="full" />
        </button>
      )}
      {fresh > 0 && (
        <button type="button" className="browser-button screen-fresh" onClick={() => watching.showPicture(newest.token)}>
          {fresh} new. Show latest
          <Icon name="next" />
        </button>
      )}
    </div>
  );
}
