import { useEffect, useRef, useState } from "react";
import type { IncidentDetail, IncidentEvent, IncidentPicture } from "../app/api";
import { unfinished } from "./following";
import { eventFor, playOf } from "./incidentData";
import { clamp, nearest, stops, untilOf } from "./lanes";

/** How much a clip shows around its event, in seconds. Mirrors `AROUND` in src-tauri/src/security/incidents.rs. */
export const AROUND = 5;
/** How long a clip that failed says so before the next one plays. */
export const SKIP_MS = 1900;

/** What moved the playhead, which says how the lanes follow it. */
export type How = "step" | "drag" | "scroll" | "play";

/** The moment looked at, and what was chosen to get there. */
interface Look {
  at: number;
  /** The token of a chosen picture. Otherwise the nearest one shows. */
  picture: string | null;
  event: IncidentEvent | null;
  camera: string | null;
  how: How;
  /** The newest picture shows, whichever that is. */
  following: boolean;
  /** How many pictures there were, to count the new ones since. */
  known: number;
}

/** The clip in the viewer. */
export interface Play {
  event: IncidentEvent;
  /** What tells one playing of it from the next, for its address. */
  play: number;
  /** Where to begin, in seconds from the start of the recording. */
  start: number;
  /** Goes up each time, so that the same clip can start again. */
  turn: number;
}

/** The first moment of an event's recording. */
const recordedFrom = (event: IncidentEvent) => Math.max(0, event.at - AROUND);

function begin(incident: IncidentDetail): Look {
  const { pictures } = incident;
  const following = unfinished(incident);
  const best = pictures.find((picture) => picture.token === incident.picture) ?? pictures[pictures.length - 1];
  return { at: best?.at ?? incident.started, picture: best?.token ?? null, event: null, camera: best?.camera ?? null, how: "step", following, known: pictures.length };
}

/** The moment `look` is at, which moves with the newest picture while following. */
function settle(look: Look, pictures: IncidentPicture[]): Look {
  const last = pictures[pictures.length - 1];
  return look.following && last ? { ...look, at: last.at, picture: last.token, event: null, camera: last.camera } : look;
}

/**
 * The moment of `incident` the page shows, and all that moves it: pictures,
 * events, the lanes, and clips that play. One with more to come follows its
 * newest picture until its owner picks another moment.
 */
export function useWatching(incident: IncidentDetail, now: number) {
  const { events, pictures } = incident;
  const end = incident.ended ?? now;
  const [chosen, setLook] = useState(() => begin(incident));
  const [clip, setClip] = useState<Play | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  /** Playing one clip after another: which there are, and the one it is at. */
  const [through, setThrough] = useState<{ clips: IncidentEvent[]; place: number } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const skip = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(skip.current), []);

  const look = settle(chosen, pictures);
  const picture = pictures.find(({ token }) => token === look.picture) ?? nearest(pictures, look.at, look.camera);
  const last = pictures[pictures.length - 1];
  const latest = picture !== undefined && picture === last;
  // The events can come in another order later, so one is found again by what it is.
  const placeOf = (event: IncidentEvent | null) => {
    const place = event ? events.findIndex(({ at, camera }) => at === event.at && camera === event.camera) : -1;
    return place < 0 ? null : place;
  };
  const chosenEvent = placeOf(clip?.event ?? look.event);
  /** The event **Play clip** plays. */
  const playable = () => {
    if (chosenEvent !== null && events[chosenEvent].camera) return chosenEvent;
    const running = events.findIndex((event) => event.camera && (!picture || event.camera === picture.camera) && look.at >= event.at && look.at <= untilOf(event, end));
    return running >= 0 ? running : eventFor(events, picture);
  };

  const move = (next: Partial<Look> & { at: number }, how: How) => setLook({ picture: null, event: null, camera: null, following: false, known: pictures.length, ...next, how });
  const stop = () => {
    window.clearTimeout(skip.current);
    setThrough(null);
    setClip(null);
    setPlaying(false);
  };
  const play = (event: IncidentEvent, from?: number) => {
    window.clearTimeout(skip.current);
    const until = untilOf(event, end);
    // Close to the end there is nothing left to see, so it starts again.
    const at = from !== undefined && from > event.at && from < until - 2 ? from : event.at;
    setClip((then) => ({ event, play: playOf(event, incident.ended), start: at === event.at ? 0 : at - recordedFrom(event), turn: (then?.turn ?? 0) + 1 }));
    setPlaying(false);
    move({ at, event, camera: event.camera }, "step");
  };
  const playPlace = (clips: IncidentEvent[], place: number) => {
    if (place >= clips.length) {
      setThrough(null);
      return false;
    }
    setThrough({ clips, place });
    play(clips[place]);
    return true;
  };

  return {
    look,
    picture,
    latest,
    /** Pictures that came while looking at another moment. */
    fresh: look.following || latest ? 0 : Math.max(0, pictures.length - look.known),
    event: chosenEvent,
    playable: playable(),
    clip,
    playing,
    speed,
    through: through && { place: through.place, of: through.clips.length },
    video,
    /** Goes to a moment. A clip that is there moves with it. */
    go: (at: number, how: How, more: { camera?: string | null; event?: IncidentEvent | null } = {}) => {
      const to = clamp(at, 0, end);
      const inside = clip && video.current && to >= recordedFrom(clip.event) && to <= untilOf(clip.event, end) + AROUND && (!more.camera || more.camera === clip.event.camera);
      if (inside && video.current) {
        video.current.pause();
        video.current.currentTime = to - recordedFrom(clip.event);
        setThrough(null);
        move({ at: to, event: clip.event, camera: clip.event.camera }, how);
        return;
      }
      stop();
      move({ at: to, ...more }, how);
    },
    showPicture: (token: string) => {
      const found = pictures.find((item) => item.token === token);
      if (!found) return;
      stop();
      move({ at: found.at, picture: token, camera: found.camera, following: incident.ended === null && found === last }, "step");
    },
    showEvent: (place: number) => {
      const event = events[place];
      stop();
      move({ at: event.at, event, camera: event.camera || null }, "step");
    },
    /** To the next picture or event, or back. */
    step: (direction: 1 | -1) => {
      const all = stops(incident);
      const next = direction > 0 ? all.find(({ at }) => at > look.at + 0.4) : all.findLast(({ at }) => at < look.at - 0.4);
      if (!next) return;
      stop();
      if ("event" in next) {
        const event = events[next.event];
        return move({ at: event.at, event, camera: event.camera || null }, "step");
      }
      const found = pictures.find((item) => item.token === next.picture);
      move({ at: next.at, picture: next.picture, camera: found?.camera, following: incident.ended === null && found === last }, "step");
    },
    playEvent: (place: number) => {
      setThrough(null);
      play(events[place]);
    },
    /** Plays the clip of this moment, or stops and starts the one in the viewer. */
    toggle: () => {
      const place = playable();
      if (clip && video.current) {
        if (playing) video.current.pause();
        else void video.current.play();
      } else if (place !== null) {
        play(events[place], look.at);
      }
    },
    playAll: () => {
      const clips = events.filter((event) => event.camera).sort((a, b) => a.at - b.at);
      if (through) stop();
      else playPlace(clips, 0);
    },
    stop,
    faster: () => {
      const next = speed === 4 ? 1 : speed * 2;
      setSpeed(next);
      if (video.current) video.current.playbackRate = next;
    },
    /** What the video says as it plays. */
    onPlaying: setPlaying,
    onTime: (seconds: number) => {
      if (!clip) return;
      const at = recordedFrom(clip.event) + seconds;
      const plays = video.current?.paused === false;
      // One moved from the lanes tells its new time too, which must not take them from the hand that moves them.
      setLook((then) => ({ ...then, at, how: plays || Math.abs(at - then.at) > 1 ? "play" : then.how }));
    },
    onEnded: () => {
      if (!through || !playPlace(through.clips, through.place + 1)) setPlaying(false);
    },
    onFailed: () => {
      if (!through) return;
      // It says why for a moment, and then the next one has its turn.
      skip.current = window.setTimeout(() => {
        if (!playPlace(through.clips, through.place + 1)) setClip(null);
      }, SKIP_MS);
    },
  };
}

export type Watching = ReturnType<typeof useWatching>;
