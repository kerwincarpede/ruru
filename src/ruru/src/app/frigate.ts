export interface FrigateStatus {
  version: string;
  cameraCount: number;
}

export interface Camera {
  name: string;
  enabled: boolean;
  mainStream: string;
  subStream: string;
  trackedObjects?: string[];
}

export function snapshotUrl(base: string, camera: string): string {
  return `${base}/api/${encodeURIComponent(camera)}/latest.webp`;
}

export function streamSocketUrl(base: string, kind: "webrtc" | "mse", stream: string): string {
  const url = new URL(`${base}/live/${kind}/api/ws`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("src", stream);
  return url.toString();
}

export function cameraLabel(name: string): string {
  const words = name.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000];
