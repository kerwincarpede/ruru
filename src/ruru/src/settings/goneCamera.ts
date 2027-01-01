import { cameraLabel } from "../app/frigate";

export function tickLabel(camera: string, gone: string[]): string {
  return gone.includes(camera) ? `${cameraLabel(camera)} (not in Frigate)` : cameraLabel(camera);
}
