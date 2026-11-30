import { afterEach, expect, it, vi } from "vitest";

import { mockCommands } from "../test/mockCommands";
import { forgetPlayback, openPlaybackCounter, REPORT_MS } from "./playbackLog";

afterEach(() => {
  forgetPlayback();
  vi.useRealTimers();
});

it("reports anonymous stream counters once a minute and joins reconnects", async () => {
  vi.useFakeTimers();
  const report = vi.fn(() => null);
  mockCommands({ report_playback: report });

  const old = openPlaybackCounter("garage");
  old.connected();
  old.paused();
  old.arrived();
  old.presented(1);
  old.close();

  const current = openPlaybackCounter("garage");
  current.connected();
  current.skipped();
  current.arrived();
  current.arrived();
  current.presented(2);
  current.presented(0);
  current.dropped(1);
  current.dropped(0);
  current.lag(1.2, 1.1, 0.1);

  await vi.advanceTimersByTimeAsync(REPORT_MS - 1);
  expect(report).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(report).toHaveBeenCalledExactlyOnceWith({
    streams: [{
      connections: 2,
      pauses: 1,
      skips: 1,
      arrived: 3,
      presented: 3,
      dropped: 1,
      lagS: 1.2,
      lagFrames: 12,
      targetS: 1.1,
    }],
  });

  current.arrived();
  current.close();
  await vi.advanceTimersByTimeAsync(REPORT_MS);
  expect(report).toHaveBeenLastCalledWith({
    streams: [expect.objectContaining({ connections: 0, arrived: 1, dropped: 0, lagS: 1.2, lagFrames: 12, targetS: 1.1 })],
  });
  await vi.advanceTimersByTimeAsync(REPORT_MS);
  expect(report).toHaveBeenCalledTimes(2);
});

it("leaves the frame count out until the stream's frame interval is known", async () => {
  vi.useFakeTimers();
  const report = vi.fn(() => null);
  mockCommands({ report_playback: report });
  openPlaybackCounter("garage").lag(-1, 1);
  await vi.advanceTimersByTimeAsync(REPORT_MS);
  expect(report).toHaveBeenCalledWith({ streams: [expect.objectContaining({ lagS: 0, lagFrames: 0, targetS: 1 })] });
});
