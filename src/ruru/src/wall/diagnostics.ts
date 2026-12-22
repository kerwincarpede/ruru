export interface FrameCounts {
  shown: number;
  dropped: number;
}

export interface FrameSample extends FrameCounts {
  at: number;
}

export function videoFrames(video: HTMLVideoElement): FrameCounts | undefined {
  const quality = video.getVideoPlaybackQuality?.();
  if (!quality) return;
  return { shown: quality.totalVideoFrames - quality.droppedVideoFrames, dropped: quality.droppedVideoFrames };
}

export function inboundVideoFrames(report: RTCStatsReport): FrameCounts | undefined {
  let counts: FrameCounts | undefined;
  report.forEach((stat: { type?: string; kind?: string; mediaType?: string; framesDecoded?: number; framesDropped?: number }) => {
    if (stat.type !== "inbound-rtp" || (stat.kind ?? stat.mediaType) !== "video" || typeof stat.framesDecoded !== "number") return;
    counts = { shown: stat.framesDecoded, dropped: stat.framesDropped ?? 0 };
  });
  return counts;
}

export const RECENT_DROPS_MS = 10_000;

export function recentDrops(history: FrameSample[], latest: FrameSample): number | undefined {
  const from = history.find((sample) => latest.at - sample.at <= RECENT_DROPS_MS && sample.at < latest.at);
  if (!from) return;
  return latest.dropped >= from.dropped ? latest.dropped - from.dropped : latest.dropped;
}

export function frameRate(before?: FrameSample, after?: FrameSample) {
  if (!before || !after || after.at <= before.at || after.shown < before.shown || after.dropped < before.dropped) return;
  return {
    fps: (after.shown - before.shown) * 1000 / (after.at - before.at),
    dropped: after.dropped - before.dropped,
  };
}
