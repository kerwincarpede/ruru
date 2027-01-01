import { useEffect, useRef, useState } from "react";
import type { IncidentEvent } from "../../app/api";
import { fileReady, Gone, SignedOut } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import { clipAddress, playOf } from "../incidentData";
import { useVisit } from "../history";
import { useKeys } from "../keys";
import PlayBar from "./PlayBar";
import { CLIP_BEFORE } from "./reel";
import { between } from "./timeline";
import { usePlayKeys } from "./usePlayKeys";

const SKIP_MS = 1900;

interface ClipProps {
  id: string;
  event: IncidentEvent;
  what: string;
  ended: number | null;
  count: { place: number; of: number };
  through: boolean;
  ahead: string[];
  speed: number;
  onSpeed: (speed: number) => void;
  onThrough: (on: boolean) => void;
  onNext: (() => void) | null;
  onClose: () => void;
}

export default function Clip({ id, event, what: seen, ended, count, through, ahead, speed, onSpeed, onThrough, onNext, onClose }: ClipProps) {
  const { report } = useVisit();
  const [address] = useState(() => clipAddress(id, event, playOf(event, ended)));
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<{ text: string; gone: boolean } | null>(null);
  const [playing, setPlaying] = useState(!report);
  if (report && playing) setPlaying(false);
  const [{ now, length }, setTime] = useState({ now: 0, length: 0 });
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const asked = new AbortController();
    fileReady(address, asked.signal).then(
      () => setReady(true),
      (error: unknown) => {
        if (asked.signal.aborted) return;
        if (error instanceof SignedOut) return onClose();
        setFailure({ text: message(error), gone: error instanceof Gone });
      },
    );
    return () => asked.abort();
  }, [address, attempt, onClose]);

  useEffect(() => {
    if (report) video.current?.pause();
  }, [report, ready]);

  const settled = ready || failure !== null;
  useEffect(() => {
    if (!settled) return;
    const asked = new AbortController();
    void (async () => {
      for (const next of ahead) {
        if (asked.signal.aborted) return;
        await fileReady(next, asked.signal).catch(() => {});
      }
    })();
    return () => asked.abort();
  }, [settled, ahead]);

  const goesOn = !report && failure !== null && through && onNext !== null;
  useEffect(() => {
    if (!goesOn || !onNext) return;
    const timer = setTimeout(onNext, SKIP_MS);
    return () => clearTimeout(timer);
  }, [goesOn, onNext]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed, ready]);

  useEffect(() => {
    if (!ready || !playing) return;
    let frame = requestAnimationFrame(function follow() {
      const { currentTime = 0, duration = 0 } = video.current ?? {};
      setTime((was) => (was.now === currentTime && was.length === duration ? was : { now: currentTime, length: Number.isFinite(duration) ? duration : 0 }));
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, playing]);

  const seek = (to: number) => {
    const element = video.current;
    if (!element || !length) return;
    element.currentTime = between(to, 0, length);
    setTime({ now: element.currentTime, length });
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.ended) element.currentTime = 0;
    if (element.paused) void element.play()?.catch(() => {});
    else element.pause();
  };
  usePlayKeys({ now, length, onToggle: toggle, onSeek: seek, on: !report });
  useKeys({ Escape: onClose }, { on: !report });

  const what = `${seen}, ${cameraLabel(event.camera)}`;
  return (
    <div className="clip" role="group" aria-label={`Clip: ${what}`} onPointerDown={(down) => down.stopPropagation()} onDoubleClick={(click) => click.stopPropagation()}>
      {failure ? (
        <div className="clip-state">
          <p role="alert">{failure.text}</p>
          {!failure.gone && !goesOn && (
            <Button
              onClick={() => {
                setFailure(null);
                setReady(false);
                setPlaying(true);
                setAttempt((before) => before + 1);
              }}
            >
              Try again
            </Button>
          )}
        </div>
      ) : ready ? (
        <video
          ref={video}
          src={address}
          aria-label={`Clip from ${cameraLabel(event.camera)}`}
          autoPlay={playing}
          muted
          playsInline
          onClick={toggle}
          onPlay={(event) => (report ? event.currentTarget.pause() : setPlaying(true))}
          onPause={() => setPlaying(false)}
          onEnded={() => !report && through && onNext?.()}
          onError={() => setFailure({ text: "This browser can’t play the clip.", gone: false })}
        />
      ) : (
        <div className="clip-state">
          <p role="status">Getting the clip from Frigate…</p>
        </div>
      )}
      <div className="clip-what">
        <span>
          {count.of > 1 && count.place >= 0 && <small className="number">{`${count.place + 1} / ${count.of} `}</small>}
          {what}
        </span>
        <IconButton icon="close" label="Close the clip" hint="Close (Esc)" kind="flat" onClick={onClose} />
      </div>
      {ready && !failure && (
        <PlayBar what="clip" playing={playing} now={now} length={length} at={exactClock(event.at - CLIP_BEFORE + now)} speed={speed} onToggle={toggle} onSeek={seek} onSpeed={onSpeed}>
          {(count.of > 1 || onNext) && <IconButton icon="skip-forward" label="Go on to the next clip" hint="Go on to the next clip when this one ends" kind="flat" pressed={through} onClick={() => onThrough(!through)} />}
        </PlayBar>
      )}
    </div>
  );
}
