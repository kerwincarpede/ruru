import type { Cite, IncidentDetail, IncidentEvent, IncidentItem } from "../../app/api";
import { live, ofKind, type Kind } from "../checks";
import { during, findClip } from "../incidentData";
import { covers, spotOn, type Spot } from "./footage";

export const PLAY_MS = 900;

const JUST = 0.06;

export interface Shot {
  camera: string;
  at: number;
  token: string | null;
}

export interface Moment {
  at: number;
  shots: Shot[];
  best: Shot;
}

export interface Choice {
  id: string | null;
  at: number | null;
  camera: string | null;
}

export interface PlayedWall {
  start: { clip: IncidentEvent };
  on: number[];
}

export interface Watched {
  start: Spot | null;
  now: Spot | null;
}

export interface Place {
  incidents: IncidentItem[];
  kind: Kind;
  item: IncidentItem | null;
  detail: IncidentDetail | null;
  newer: IncidentItem | null;
  older: IncidentItem | null;
  moments: Moment[];
  index: number;
  moment: Moment | null;
  shot: Shot | null;
  poster: string | null;
  time: number | null;
  camera: string | null;
  cameras: string[];
  live: boolean;
  following: boolean;
  playing: boolean;
  clip: number | null;
  played: IncidentEvent | null;
  through: boolean;
  wall: PlayedWall | null;
  footage: Watched | null;
  panel: boolean;
}

export interface Target {
  at?: number;
  camera?: string;
  play?: boolean;
  clip?: IncidentEvent;
}

export interface PlaceActions {
  choose: (id: string, target?: Target) => void;
  jump: (at: number, camera?: string) => void;
  scrub: (id: string, at: number) => void;
  step: (by: 1 | -1) => void;
  walk: (by: 1 | -1) => void;
  skip: (to: "newer" | "older") => void;
  pick: (camera: string | null) => boolean;
  follow: () => void;
  play: () => void;
  pause: () => void;
  showClip: (event: IncidentEvent | null, through?: boolean) => void;
  goThrough: (on: boolean) => void;
  showWall: (from: IncidentEvent | null) => void;
  tellWall: (on: IncidentEvent[]) => void;
  watch: (start?: Spot) => void;
  awaitVideo: (id: string) => void;
  tellWatched: (now: Spot) => void;
  showPictures: () => void;
  visit: (at: number, camera?: string) => void;
  settle: () => void;
  showPanel: (open: boolean) => void;
  filterBy: (kind: Kind) => boolean;
}

const picturesIn = (cites: Cite[]) => cites.flatMap((cite) => ("picture" in cite ? [cite.picture] : []));

function citedIn({ report }: IncidentDetail): Set<string> {
  if (!report) return new Set();
  const said = [...(report.diagram?.steps ?? []), ...report.summary, ...report.observations, ...report.conclusions];
  return new Set(said.flatMap(({ cites }) => picturesIn(cites)));
}

export function momentsOf(item: IncidentItem, detail: IncidentDetail | null): Moment[] {
  const shots: Shot[] = detail ? detail.pictures : item.moments.map(({ camera, at }) => ({ camera, at, token: null }));
  const grouped = new Map<number, Shot[]>();
  for (const { camera, at, token } of shots) grouped.set(at, [...(grouped.get(at) ?? []), { camera, at, token }]);
  const cover = shots.find(({ token }) => token !== null && token === item.picture);
  const cited = detail ? citedIn(detail) : new Set<string>();
  const events = detail?.events ?? [];
  return [...grouped]
    .sort(([a], [b]) => a - b)
    .map(([at, inside]) => {
      const best =
        inside.find(({ token }) => token !== null && token === cover?.token) ??
        inside.find(({ token }) => token !== null && cited.has(token)) ??
        inside.find((shot) => events.some((event) => during(event, shot))) ??
        inside.find(({ camera }) => camera === cover?.camera) ??
        inside[0];
      return { at, shots: inside, best };
    });
}

export function lastBefore(moments: Moment[], at: number): number {
  return Math.max(0, moments.findLastIndex((moment) => moment.at <= at + JUST));
}

export function nearest(moments: Moment[], at: number): number {
  return moments.reduce((best, moment, index) => (Math.abs(moment.at - at) < Math.abs(moments[best].at - at) ? index : best), 0);
}

export function camerasOf(item: IncidentItem, detail: IncidentDetail | null): string[] {
  const seen = [...(detail?.pictures ?? item.moments), ...(detail?.events ?? [])].map(({ camera }) => camera);
  return [...new Set([...seen.slice(0, (detail?.pictures ?? item.moments).length), ...item.cameras, ...seen])].filter(Boolean);
}

export function spanOf(item: IncidentItem, detail: IncidentDetail | null, now: number): { from: number; to: number } {
  const end = item.ended ?? now;
  const events = (detail?.events ?? []).flatMap(({ at, until }) => [at, until ?? (item.ended === null ? now : at)]);
  const all = [item.started, end, ...item.moments.map(({ at }) => at), ...events];
  const from = Math.min(...all);
  return { from, to: Math.max(from + 1, ...all) };
}

function startOf(item: IncidentItem, moments: Moment[]): number {
  if (live(item)) return moments.length - 1;
  return Math.max(0, moments.findIndex(({ shots }) => shots.some(({ token }) => token !== null && token === item.picture)));
}

interface State extends Choice {
  kind: Kind;
  playing: boolean;
  clip: IncidentEvent | null;
  through: boolean;
  wall: { start: PlayedWall["start"]; on: IncidentEvent[] } | null;
  watching: boolean;
  returning: boolean;
  start: Spot | null;
  watched: Spot | null;
  awaited: string | null;
  panel: boolean;
}

interface Outside {
  panel?: boolean;
  detailOf: (id: string) => IncidentDetail | null;
  moved: (choice: Choice & { id: string }) => void;
}

export function createPlace({ detailOf, moved, panel = false }: Outside) {
  let items: IncidentItem[] = [];
  let passed = new Set<string>();
  let state: State = { id: null, at: null, camera: null, kind: "all", playing: false, clip: null, through: false, wall: null, watching: true, returning: false, start: null, watched: null, awaited: null, panel };
  let timer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<() => void>();

  const look = (): Place => {
    const incidents = items.filter((item) => state.kind === "all" || passed.has(item.id) || item.id === state.id);
    const place = incidents.findIndex(({ id }) => id === state.id);
    const known = state.id === null ? null : detailOf(state.id);
    const item = incidents[place] ?? known;
    const moments = item ? momentsOf(item, known) : [];
    let index = 0;
    if (item) index = state.at === null ? startOf(item, moments) : lastBefore(moments, state.at);
    const moment = moments[index] ?? null;
    const shot = moment && (moment.shots.find(({ camera }) => camera === state.camera) ?? moment.best);
    const going = item !== null && live(item);
    const events = known?.events ?? [];
    const footage = known?.footage && state.watching && state.clip === null && state.wall === null ? { start: state.start, now: state.watched } : null;
    return {
      incidents,
      kind: state.kind,
      item,
      detail: known,
      newer: incidents[place - 1] ?? null,
      older: place < 0 ? null : (incidents[place + 1] ?? null),
      moments,
      index,
      moment,
      shot,
      poster: shot?.token ?? (known ? null : (item?.picture ?? null)),
      time: state.at ?? moment?.at ?? item?.started ?? null,
      camera: state.camera,
      cameras: item ? camerasOf(item, known) : [],
      live: going,
      following: going && state.at === null,
      playing: state.playing && !footage,
      clip: state.clip && findClip(events, state.clip),
      played: state.clip,
      through: state.through,
      wall: state.wall && { start: state.wall.start, on: state.wall.on.map((clip) => findClip(events, clip)) },
      footage,
      panel: state.panel,
    };
  };

  let shown = look();

  const refresh = () => {
    const before = shown;
    shown = look();
    if (before.following && !shown.live && before.item?.id === shown.item?.id && before.moment) {
      state = { ...state, at: before.moment.at };
      shown = look();
    }
    const came = shown.detail?.footage && before.detail && !before.detail.footage && before.item?.id === shown.item?.id;
    if (came && state.awaited === state.id) {
      state = { ...state, watching: true, start: null, watched: null, playing: false, awaited: null };
      shown = look();
    } else if (came && shown.footage && before.moments.length > 0) {
      state = { ...state, watching: false };
      shown = look();
    }
    for (const listener of [...listeners]) listener();
  };
  const change = (next: Partial<State>) => {
    state = { ...state, ...next };
    if (state.clip === null) state.through = false;
    if (!state.playing) clearInterval(timer);
    shown = look();
    for (const listener of [...listeners]) listener();
  };
  const move = (next: Partial<State>) => {
    change({ clip: null, through: false, wall: null, watching: false, returning: false, start: null, watched: null, ...next });
    if (state.id !== null) moved({ id: state.id, at: state.at, camera: state.camera });
  };
  const still = { playing: false };
  const at = (index: number) => ({ at: shown.moments[index]?.at ?? null });

  const run = () => {
    clearInterval(timer);
    timer = setInterval(() => {
      const next = shown.index + 1;
      move({ ...at(next), playing: next < shown.moments.length - 1 });
    }, PLAY_MS);
  };

  const actions: PlaceActions = {
    choose: (id, { at: time, camera, play = false, clip = null } = {}) => {
      move({ id, at: time ?? null, camera: camera ?? (id === state.id ? state.camera : null), clip, watching: time === undefined, ...still });
      if (play && !shown.footage) actions.play();
    },
    jump: (time, camera) => {
      const from = camera ? shown.moments.filter(({ shots }) => shots.some((shot) => shot.camera === camera)) : shown.moments;
      const among = from.length > 0 ? from : shown.moments;
      move({ at: among[nearest(among, time)]?.at ?? time, camera: camera ?? state.camera, ...still });
    },
    scrub: (id, time) => move({ id, at: time, camera: id === state.id ? state.camera : null, returning: state.watching || state.returning, ...still }),
    step: (by) => {
      if (shown.moments[shown.index + by]) move({ ...at(shown.index + by), ...still });
    },
    walk: (by) => {
      if (shown.moments[shown.index + by]) return actions.step(by);
      const next = by === 1 ? shown.newer : shown.older;
      if (!next) return;
      const times = next.moments.map((moment) => moment.at);
      const edge = by === 1 ? Math.min(...times) : Math.max(...times);
      move({ id: next.id, at: times.length > 0 ? edge : null, camera: null, ...still });
    },
    skip: (to) => {
      const next = shown[to];
      if (next) actions.choose(next.id);
    },
    pick: (camera) => {
      const film = shown.footage && shown.detail?.footage;
      const spot = film && camera !== null && spotOn(film, camera, shown.footage?.now?.at ?? 0);
      if (spot) {
        actions.watch(spot);
        return true;
      }
      if (camera === null || shown.moment?.shots.some((shot) => shot.camera === camera)) {
        move({ camera, ...still });
        return true;
      }
      if (!shown.moments.some(({ shots }) => shots.some((shot) => shot.camera === camera))) return false;
      actions.jump(shown.moment?.at ?? 0, camera);
      return true;
    },
    follow: () => move({ at: null, ...still }),
    play: () => {
      if (shown.moments.length < 2) return;
      const first = shown.index >= shown.moments.length - 1 ? at(0) : at(shown.index);
      move({ ...first, playing: true });
      run();
    },
    pause: () => {
      if (state.playing) change(still);
    },
    showClip: (clip, through = state.through) => change({ clip, through, wall: null, ...still }),
    goThrough: (through) => change({ through }),
    showWall: (clip) => change({ clip: null, wall: clip === null ? null : { start: { clip }, on: state.wall?.on ?? [] }, ...still }),
    tellWall: (on) => {
      if (state.wall) change({ wall: { ...state.wall, on } });
    },
    watch: (start) => change({ clip: null, wall: null, watching: true, returning: false, start: start ?? null, watched: null, ...still }),
    awaitVideo: (awaited) => change({ awaited }),
    tellWatched: (watched) => {
      if (shown.footage) change({ watched });
    },
    showPictures: () => {
      const { live: going, footage } = shown;
      if (going) actions.follow();
      else if (footage?.now) actions.jump(footage.now.at, footage.now.camera);
      else move(still);
    },
    visit: (time, camera) => {
      const film = shown.footage && shown.detail?.footage;
      if (film && covers(film, time, camera)) actions.watch({ at: time, camera: camera ?? "" });
      else actions.jump(time, camera);
    },
    settle: () => {
      if (state.returning) actions.watch(state.at === null ? undefined : { at: state.at, camera: shown.shot?.camera ?? "" });
    },
    showPanel: (panel) => change({ panel }),
    filterBy: (kind) => {
      const pass = items.filter((item) => ofKind(kind, item));
      if (pass.length === 0) return false;
      passed = new Set(pass.map(({ id }) => id));
      if (passed.has(state.id ?? "")) change({ kind });
      else move({ kind, id: pass[0].id, at: null, camera: null, watching: true, ...still });
      return true;
    },
  };

  return {
    ...actions,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    now: () => shown,
    see: (next: IncidentItem[]) => {
      const known = new Set(items.map(({ id }) => id));
      for (const item of next) if (!known.has(item.id) && ofKind(state.kind, item)) passed.add(item.id);
      items = next;
      refresh();
    },
    refresh,
    arrive: ({ id, at: time, camera }: Choice) => {
      if (id === state.id && time === state.at && camera === state.camera) return;
      const same = id === state.id;
      const looks = same ? state.watching && time === state.at : time === null;
      const listed = state.kind === "all" || passed.has(id ?? "");
      change({ id, at: time, camera, clip: same ? state.clip : null, wall: same ? state.wall : null, playing: same && state.playing, watching: looks, returning: false, start: null, watched: null, ...(listed ? {} : { kind: "all" as const }) });
    },
    stop: () => clearInterval(timer),
  };
}

export type PlaceStore = ReturnType<typeof createPlace>;
