import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { IncidentEvent } from "../../app/api";
import { fileReady, Gone, SignedOut } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock, lasting } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import { clipAddress, playOf } from "../incidentData";
import { useKeys } from "../keys";
import { between } from "./timeline";

const BEFORE = 5;
const SKIP = 5;
const SKIP_MS = 1900;
const SPEEDS = [1, 2, 4];

interface ClipProps {
  id: string;
  event: IncidentEvent;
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

export default function Clip({ id, event, ended, count, through, ahead, speed, onSpeed, onThrough, onNext, onClose }: ClipProps) {
  const [address] = useState(() => clipAddress(id, event, playOf(event, ended)));
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<{ text: string; gone: boolean } | null>(null);
  const [playing, setPlaying] = useState(true);
  const [{ now, length }, setTime] = useState({ now: 0, length: 0 });
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);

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

  const goesOn = failure !== null && through && onNext !== null;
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
  const seekTo = ({ clientX }: { clientX: number }) => {
    const box = track.current?.getBoundingClientRect();
    if (box?.width) seek(((clientX - box.left) / box.width) * length);
  };
  const grab = (down: ReactPointerEvent<HTMLDivElement>) => {
    if (down.button !== 0) return;
    down.currentTarget.setPointerCapture?.(down.pointerId);
    seekTo(down);
  };
  useKeys({
    " ": toggle,
    ArrowLeft: () => seek(now - SKIP),
    ArrowRight: () => seek(now + SKIP),
    Home: () => seek(0),
    End: () => seek(length),
    Escape: onClose,
  });

  const what = `${event.what}, ${cameraLabel(event.camera)}`;
  const at = exactClock(event.at - BEFORE + now);
  const part = length ? between(now / length, 0, 1) : 0;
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
          autoPlay
          muted
          playsInline
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => through && onNext?.()}
          onError={() => setFailure({ text: "This browser can’t play the clip.", gone: false })}
        />
      ) : (
        <div className="clip-state">
          <p role="status">Getting the clip from Frigate…</p>
        </div>
      )}
      <div className="clip-what">
        <span>
          {count.of > 1 && <small className="number">{`${count.place + 1} / ${count.of} `}</small>}
          {what}
        </span>
        <IconButton icon="close" label="Close the clip" hint="Close (Esc)" kind="flat" onClick={onClose} />
      </div>
      {ready && !failure && (
        <div className="clip-bar">
          <IconButton icon={playing ? "pause" : "play"} label={playing ? "Pause the clip" : "Resume the clip"} kind="flat" className="clip-play" onClick={toggle} />
          <div
            ref={track}
            className="clip-track"
            role="slider"
            tabIndex={0}
            aria-label="Time in the clip"
            aria-valuemin={0}
            aria-valuemax={Math.round(length)}
            aria-valuenow={Math.round(now)}
            aria-valuetext={`${at}, ${lasting(now)} of ${lasting(length)}`}
            onPointerDown={grab}
            onPointerMove={(move) => move.currentTarget.hasPointerCapture?.(move.pointerId) && seekTo(move)}
          >
            <i style={{ transform: `scaleX(${part})` }} />
            <u style={{ left: `${part * 100}%` }} />
          </div>
          <span className="clip-time">{at}</span>
          <button type="button" className="clip-speed" aria-label={`Speed ${speed}×`} title="Speed" onClick={() => onSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}>
            {speed}×
          </button>
          {count.of > 1 && <IconButton icon="skip-forward" label="Go on to the next clip" hint="Go on to the next clip when this one ends" kind="flat" pressed={through} onClick={() => onThrough(!through)} />}
        </div>
      )}
    </div>
  );
}
