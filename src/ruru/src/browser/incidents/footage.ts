import type { AiCut, Footage, FootagePiece, Scene } from "../../app/api";
import { partsAt, realAt, reelFrom, timeAt, type Piece, type Reel } from "./reel";
import { between } from "./timeline";

const EDGE = 1;
const LAST = 0.01;

export interface Spot {
  at: number;
  camera: string;
}

export interface Mark {
  at: number;
  kind: "cut" | "trigger";
}

const seconds = (thousandths: number) => thousandths / 1000;
const away = ({ from, to }: { from: number; to: number }, at: number) => Math.max(from - at, at - to, 0);
const nearest = <T extends { from: number; to: number }>(pieces: T[], at: number) => pieces.reduce((best, one) => (away(one, at) < away(best, at) ? one : best));
const onClock = ({ from, to }: FootagePiece) => ({ from: seconds(from), to: seconds(to) });

export function footageAddress(id: string, { number }: Footage): string {
  return `/files/${id}/footage-${number}.mp4`;
}

export function reelOfFootage(id: string, footage: Footage, cut: AiCut | null = null): Reel {
  const address = footageAddress(id, footage);
  const covered = new Map<string, number>();
  const whole = footage.pieces.flatMap((piece, clip): Piece[] => {
    const { camera } = piece;
    const { from, to } = onClock(piece);
    const begins = Math.max(from, covered.get(camera) ?? from);
    if (to <= begins) return [];
    covered.set(camera, to);
    return [{ clip, key: camera, camera, starts: seconds(piece.from - piece.at), from: begins, to, address }];
  });
  if (!cut) return reelFrom(whole);
  const shown = cut.scenes.flatMap(({ cameras, from, to }) =>
    whole
      .filter((piece) => cameras.includes(piece.camera) && piece.from < to && piece.to > from)
      .sort((a, b) => cameras.indexOf(a.camera) - cameras.indexOf(b.camera))
      .map((piece) => ({ ...piece, from: Math.max(piece.from, from), to: Math.min(piece.to, to), lead: cameras.length > 1 && piece.camera === cameras[0] })),
  );
  return reelFrom(shown);
}

export function sceneAt({ scenes }: AiCut, at: number): Scene | null {
  return scenes.find(({ from, to }) => from <= at && at < to) ?? null;
}

export function shows(reel: Reel, { at, camera }: Spot): boolean {
  return reel.pieces.some((piece) => (!camera || piece.camera === camera) && away(piece, at) <= EDGE);
}

export function covers({ pieces }: Footage, at: number, camera?: string): boolean {
  return pieces.some((piece) => (!camera || piece.camera === camera) && away(onClock(piece), at) <= EDGE);
}

export function spotOn({ pieces }: Footage, camera: string, at: number): Spot | null {
  const mine = pieces.filter((piece) => piece.camera === camera).map(onClock);
  if (mine.length === 0) return null;
  const { from, to } = nearest(mine, at);
  return { at: at >= from && at < to ? at : from, camera };
}

export function timeOf(reel: Reel, { at, camera }: Spot): number {
  const mine = reel.recorded.filter((piece) => piece.camera === camera);
  const piece = nearest(mine.some((one) => away(one, at) <= EDGE) ? mine : reel.recorded, at);
  return timeAt(reel, between(at, piece.from, piece.to - LAST));
}

export function camerasAt(reel: Reel, time: number): Piece[] {
  return partsAt(reel, reel.pieces, time);
}

export function marksOf(reel: Reel, triggers: number[], cut: AiCut | null = null): Mark[] {
  const length = reel.length || 1;
  const starts = cut ? cut.scenes.map(({ from }) => from).filter((from) => shows(reel, { at: from, camera: "" })) : [];
  const cuts = new Set([...reel.runs.map(({ at }) => at), ...starts.map((from) => timeAt(reel, from))]);
  const alarms = triggers.filter((at) => reel.runs.some((run) => away(run, at) === 0));
  return [...[...cuts].filter((at) => at > 0 && at < reel.length).map((at): Mark => ({ at: at / length, kind: "cut" })), ...alarms.map((at): Mark => ({ at: timeAt(reel, at) / length, kind: "trigger" }))];
}

export function originalAddress(id: string, { pieces }: Footage, reel: Reel, time: number, camera: string): string | null {
  const at = realAt(reel, time);
  const mine = pieces.filter((piece) => piece.camera === camera);
  if (mine.length === 0) return null;
  const { from, to } = nearest(mine.map(onClock), at);
  return `/files/${id}/clip-${Math.floor(from)}-${Math.ceil(to)}-${encodeURIComponent(camera)}.mp4`;
}
