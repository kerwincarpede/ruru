import type { Activity, CameraActivity } from "../app/api";

export const HERO_HOLD_MS = 10_000;
export const HERO_GRACE_MS = 5_000;

export interface Pick {
  camera: string;
  since: number;
  seen: number;
  qualified: boolean;
}

export interface DynamicState {
  heroes: [Pick | null, Pick | null];
  takeover: Pick | null;
  dismissed: { heroes: string[]; takeover: string[] };
}

export const IDLE: DynamicState = { heroes: [null, null], takeover: null, dismissed: { heroes: [], takeover: [] } };

export interface DynamicInput {
  cameras: string[];
  activity: Activity;
  priority: string[];
  ignored?: string[];
  now: number;
}

export function seesObjects(activity: CameraActivity | undefined, ignored: string[] = []): boolean {
  return Object.entries(activity?.objects ?? {}).some(([label, count]) => count > 0 && !ignored.includes(label));
}

export function seesPerson(activity: CameraActivity | undefined): boolean {
  return (activity?.objects.person ?? 0) > 0;
}

function stays(pick: Pick, qualifies: boolean, now: number): boolean {
  return qualifies || now - pick.seen < HERO_GRACE_MS || now - pick.since < HERO_HOLD_MS;
}

function qualifiers({ cameras, activity, priority, ignored = [] }: Omit<DynamicInput, "now">) {
  const onWall = new Set(cameras);
  return {
    hero: (camera: string) => onWall.has(camera) && seesObjects(activity[camera], ignored),
    takeover: (camera: string) => onWall.has(camera) && priority.includes(camera) && seesPerson(activity[camera]),
  };
}

export function stepDynamic(state: DynamicState, input: DynamicInput): DynamicState {
  const { now, cameras } = input;
  const qualifies = qualifiers(input);
  const dismissed = { heroes: state.dismissed.heroes.filter(qualifies.hero), takeover: state.dismissed.takeover.filter(qualifies.takeover) };
  const keep = (pick: Pick | null, test: (camera: string) => boolean, put: string[]): Pick | null => {
    if (!pick || !cameras.includes(pick.camera) || put.includes(pick.camera)) return null;
    const qualifying = test(pick.camera);
    const next = qualifying || pick.qualified ? { ...pick, seen: now, qualified: qualifying } : pick;
    return stays(next, qualifying, now) ? next : null;
  };
  const heroes = state.heroes.map((pick) => keep(pick, qualifies.hero, dismissed.heroes)) as DynamicState["heroes"];
  for (const camera of cameras) {
    const place = heroes.indexOf(null);
    if (place < 0) break;
    if (qualifies.hero(camera) && !dismissed.heroes.includes(camera) && !heroes.some((pick) => pick?.camera === camera)) {
      heroes[place] = { camera, since: now, seen: now, qualified: true };
    }
  }
  let takeover = keep(state.takeover, qualifies.takeover, dismissed.takeover);
  if (!takeover) {
    const camera = cameras.find((name) => qualifies.takeover(name) && !dismissed.takeover.includes(name));
    if (camera) takeover = { camera, since: now, seen: now, qualified: true };
  }
  return { heroes, takeover, dismissed };
}

export function dismissDynamic(state: DynamicState, input: Omit<DynamicInput, "now">): DynamicState {
  const qualifies = qualifiers(input);
  const add = (list: string[], more: string[]) => [...list, ...more.filter((camera) => !list.includes(camera))];
  if (state.takeover) {
    const now = input.cameras.filter(qualifies.takeover);
    return { ...state, takeover: null, dismissed: { ...state.dismissed, takeover: add(state.dismissed.takeover, [state.takeover.camera, ...now]) } };
  }
  const shown = state.heroes.flatMap((pick) => (pick ? [pick.camera] : []));
  if (shown.length === 0) return state;
  const now = input.cameras.filter(qualifies.hero);
  return { ...state, heroes: [null, null], dismissed: { ...state.dismissed, heroes: add(state.dismissed.heroes, [...shown, ...now]) } };
}

export function nextExpiry(state: DynamicState, input: DynamicInput): number | null {
  const qualifies = qualifiers(input);
  const ends = [
    ...state.heroes.flatMap((pick) => (pick && !qualifies.hero(pick.camera) ? [pick] : [])),
    ...(state.takeover && !qualifies.takeover(state.takeover.camera) ? [state.takeover] : []),
  ].map((pick) => Math.max(pick.seen + HERO_GRACE_MS, pick.since + HERO_HOLD_MS));
  return ends.length ? Math.min(...ends) : null;
}

export type DynamicView =
  | { kind: "overview" }
  | { kind: "heroes"; heroes: string[] }
  | { kind: "takeover"; camera: string; heroes: string[] };

export function dynamicView(state: DynamicState): DynamicView {
  const heroes = state.heroes.flatMap((pick) => (pick ? [pick.camera] : []));
  if (state.takeover) return { kind: "takeover", camera: state.takeover.camera, heroes };
  return heroes.length ? { kind: "heroes", heroes } : { kind: "overview" };
}
