export type StreamKind = "main" | "sub";

export const AUTO_MAIN_RATIO = 1.5;
export const AUTO_MAIN_PX = 960;
export const AUTO_HYSTERESIS = 0.8;
export const AUTO_SETTLE_MS = 400;

export function automaticStream(devicePx: number, subWidth: number | undefined, previous?: StreamKind): StreamKind {
  const threshold = subWidth ? subWidth * AUTO_MAIN_RATIO : AUTO_MAIN_PX;
  return devicePx >= (previous === "main" ? threshold * AUTO_HYSTERESIS : threshold) ? "main" : "sub";
}

const widths = new Map<string, number>();

export function recordWidth(base: string, stream: string, width: number): void {
  if (width > 0) widths.set(`${base}\n${stream}`, width);
}

export function knownWidth(base: string, stream: string): number | undefined {
  return widths.get(`${base}\n${stream}`);
}

export function forgetWidths(): void {
  widths.clear();
}
