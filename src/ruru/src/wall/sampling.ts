export const SAMPLE_MS = 5000;

const samplers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

export function sampleTogether(sample: () => void): () => void {
  samplers.add(sample);
  timer ??= setInterval(() => samplers.forEach((take) => take()), SAMPLE_MS);
  return () => {
    samplers.delete(sample);
    if (samplers.size > 0 || !timer) return;
    clearInterval(timer);
    timer = null;
  };
}
