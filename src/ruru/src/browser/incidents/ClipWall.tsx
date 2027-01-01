import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { IncidentDetail, IncidentEvent } from "../../app/api";
import { fileReady, Gone, SignedOut } from "../../app/bridge";
import { cameraLabel } from "../../app/frigate";
import { exactClock } from "../../app/times";
import { message } from "../../settings/securityText";
import Button, { IconButton } from "../../ui/Button";
import { useVisit } from "../history";
import { placeOfClip } from "../incidentData";
import { useKeys } from "../keys";
import PlayBar from "./PlayBar";
import { leadOf, partsAt, realAt, reelOf, tilesAt, timeAt, type Piece } from "./reel";
import { useLarger } from "./useLarger";
import { usePlayKeys } from "./usePlayKeys";
import { useWallClock } from "./useWallClock";
import WallGrid from "./WallGrid";

const AT_ONCE = 3;
const SOON = 8;

type Found = "ready" | { text: string; gone: boolean };

interface ClipWallProps {
  detail: IncidentDetail;
  start: { clip: IncidentEvent };
  speed: number;
  onSpeed: (speed: number) => void;
  onShown: (clips: IncidentEvent[]) => void;
  onClose: () => void;
}

const failed = (found: Found | undefined) => found !== undefined && found !== "ready";

function useFound(pieces: Piece[], onClose: () => void) {
  const [found, setFound] = useState<Record<number, Found | undefined>>({});
  const asked = useRef<AbortController>(null);
  const get = useCallback(
    async ({ clip, address }: Piece, signal: AbortSignal) => {
      const tell = (next: Found) => setFound((now) => ({ ...now, [clip]: next }));
      try {
        await fileReady(address, signal);
        tell("ready");
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof SignedOut) return onClose();
        tell({ text: message(error), gone: error instanceof Gone });
      }
    },
    [onClose],
  );
  useEffect(() => {
    const asking = new AbortController();
    asked.current = asking;
    const left = [...pieces].sort((a, b) => a.from - b.from);
    const work = async () => {
      for (let next = left.shift(); next && !asking.signal.aborted; next = left.shift()) await get(next, asking.signal);
    };
    for (let worker = 0; worker < AT_ONCE; worker += 1) void work();
    return () => asking.abort();
  }, [pieces, get]);
  const again = (piece: Piece) => {
    setFound((now) => ({ ...now, [piece.clip]: undefined }));
    if (asked.current) void get(piece, asked.current.signal);
  };
  const broken = useCallback((clip: number) => setFound((now) => ({ ...now, [clip]: { text: "This browser can’t play the clip.", gone: false } })), []);
  return { found, again, broken };
}

interface FilmProps {
  piece: Piece;
  keep: (key: string, video: HTMLVideoElement | null) => void;
  onError: (clip: number) => void;
}

const Film = memo(function Film({ piece: { clip, key, address, camera }, keep, onError }: FilmProps) {
  const video = useCallback((element: HTMLVideoElement | null) => keep(key, element), [key, keep]);
  return <video ref={video} src={address} aria-label={`Clip from ${cameraLabel(camera)}`} preload="auto" muted playsInline onError={() => onError(clip)} />;
});

function Wall({ detail, start, speed, onSpeed, onShown, onClose }: ClipWallProps) {
  const { report } = useVisit();
  const [{ events, reel }] = useState(() => ({ events: detail.events, reel: reelOf(detail) }));
  const { found, again, broken } = useFound(reel.pieces, onClose);
  const { root, larger, over, toggle: enlarge } = useLarger();
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const { time, playing, go, aim, seek, toggle, keep } = useWallClock({ reel, speed, bad: (clip) => failed(found[clip]) });

  useEffect(() => {
    const chosen = placeOfClip(events, start.clip);
    const span = reel.spans.find(({ clip }) => clip === chosen);
    aim(() => (span ? timeAt(reel, span.from) : 0), false);
  }, [events, reel, start, aim]);

  useEffect(() => {
    if (report && playing) go(time, false);
  }, [report, playing, time, go]);

  const shown = partsAt(reel, reel.spans, time)
    .map(({ clip }) => clip)
    .join(" ");
  useEffect(() => onShown(shown ? shown.split(" ").map((clip) => events[Number(clip)]) : []), [events, shown, onShown]);

  usePlayKeys({ now: time, length: reel.length, onToggle: toggle, onSeek: seek, on: !report });
  useKeys({ f: enlarge, Escape: larger ? enlarge : onClose }, { on: !report });

  const active = partsAt(reel, reel.pieces, time);
  const wanted = chosen === null || active.some(({ camera }) => camera === chosen) ? chosen : leadOf(active, "starts");
  const large = active.length > 1 ? (wanted ?? null) : null;
  const tiles = tilesAt(reel, time, SOON * speed).filter(({ piece, on }) => on || found[piece.clip] === "ready");
  return (
    <div ref={root} className={over ? "clipwall is-over" : "clipwall"} role="group" aria-label="All clips">
      <WallGrid tiles={tiles} large={large} onLarge={setChosen} about={({ clip }) => <span>{events[clip].what}</span>}>
        {({ piece }) => {
          const state = found[piece.clip];
          if (state === "ready") return <Film piece={piece} keep={keep} onError={broken} />;
          return (
            <>
              <div className="clipwall-state">{state ? <p role="alert">{state.text}</p> : <p role="status">Getting the clip from Frigate…</p>}</div>
              {state && !state.gone && (
                <Button
                  className="clipwall-again"
                  onClick={() => {
                    aim(() => timeAt(reel, piece.from), false);
                    again(piece);
                  }}
                >
                  Try again
                </Button>
              )}
            </>
          );
        }}
      </WallGrid>
      <PlayBar what="clips" playing={playing} now={time} length={reel.length} at={exactClock(realAt(reel, time))} speed={speed} onToggle={toggle} onSeek={seek} onSpeed={onSpeed}>
        <IconButton icon="full-screen" label="Larger" hint={larger ? "Make the clips smaller (F)" : "Make the clips larger (F)"} kind="flat" pressed={larger} onClick={enlarge} />
        <IconButton icon="close" label="Close the clips" hint="Close (Esc)" kind="flat" onClick={onClose} />
      </PlayBar>
    </div>
  );
}

export default function ClipWall(props: ClipWallProps) {
  const { detail, start } = props;
  const [kept, setKept] = useState({ detail, count: 0 });
  if (kept.detail !== detail && placeOfClip(kept.detail.events, start.clip) < 0 && placeOfClip(detail.events, start.clip) >= 0) setKept({ detail, count: kept.count + 1 });
  return <Wall key={kept.count} {...props} detail={kept.detail} />;
}
