import type { Footage, FootagePiece } from "../../app/api";
import { between } from "./timeline";

const EDGE = 1;

export interface Spot {
  at: number;
  camera: string;
}

export interface Mark {
  at: number;
  kind: "camera" | "trigger";
}

const seconds = (thousandths: number) => thousandths / 1000;
const away = ({ from, to }: FootagePiece, at: number) => Math.max(seconds(from) - at, at - seconds(to), 0);

export function lengthOf({ length }: Footage): number {
  return seconds(length);
}

export function pieceAt({ pieces }: Footage, time: number): FootagePiece {
  return pieces[Math.max(0, pieces.findLastIndex(({ at }) => seconds(at) <= time))];
}

export function spotAt(footage: Footage, time: number): Spot {
  const { camera, from, to, at } = pieceAt(footage, time);
  return { at: between(seconds(from) + time - seconds(at), seconds(from), seconds(to)), camera };
}

export function covers({ pieces }: Footage, at: number, camera?: string): boolean {
  return pieces.some((piece) => (!camera || piece.camera === camera) && away(piece, at) <= EDGE);
}

export function spotOn({ pieces }: Footage, camera: string, at: number): Spot | null {
  const mine = pieces.filter((piece) => piece.camera === camera);
  if (mine.length === 0) return null;
  const { from, to } = mine.reduce((best, one) => (away(one, at) < away(best, at) ? one : best));
  return { at: at >= seconds(from) && at < seconds(to) ? at : seconds(from), camera };
}

export function timeOf({ pieces }: Footage, { at, camera }: Spot): number {
  const mine = pieces.filter((piece) => piece.camera === camera);
  const among = mine.some((piece) => away(piece, at) <= EDGE) ? mine : pieces;
  const piece = among.reduce((best, one) => (away(one, at) < away(best, at) ? one : best));
  return seconds(piece.at) + between(at, seconds(piece.from), seconds(piece.to)) - seconds(piece.from);
}

export function marksOf(footage: Footage): Mark[] {
  const { pieces, triggers } = footage;
  const length = lengthOf(footage) || 1;
  const changes = pieces.slice(1).map(({ at }): Mark => ({ at: seconds(at) / length, kind: "camera" }));
  const alarms = pieces.flatMap((piece) => triggers.filter((at) => away(piece, at) === 0).map((at): Mark => ({ at: (seconds(piece.at) + at - seconds(piece.from)) / length, kind: "trigger" })));
  return [...changes, ...alarms];
}

export function footageAddress(id: string, { number }: Footage): string {
  return `/files/${id}/footage-${number}.mp4`;
}

export function originalAddress(id: string, { camera, from, to }: FootagePiece): string {
  return `/files/${id}/clip-${Math.floor(seconds(from))}-${Math.ceil(seconds(to))}-${encodeURIComponent(camera)}.mp4`;
}
