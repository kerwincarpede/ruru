import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TileDiagnostics from "./TileDiagnostics";

afterEach(() => vi.useRealTimers());

it("shows frames shown and dropped, recently and since connecting, and starts again on reconnect", async () => {
  vi.useFakeTimers();
  const element = document.createElement("video");
  let frames = 100, drops = 5, generation = 1;
  const probe = vi.fn(() => ({ transport: "WebRTC", status: "connected" as const, generation, fallback: false, target: undefined }));
  // The player's counters: the connection's stats for WebRTC, the frames shown on screen for MSE.
  const counts = vi.fn(async () => ({ shown: frames, dropped: drops }));
  const { unmount } = render(<TileDiagnostics video={{ current: element }} player={{ current: { connection: probe, frames: counts } }} stream="example_sub" state="playing" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText("WebRTC · connected")).toBeInTheDocument();
  expect(screen.getByText("Dropped — in 10 s · 5 since connecting (4.8%)")).toBeInTheDocument();
  // WebRTC has no buffer to report.
  expect(screen.queryByText(/behind/)).not.toBeInTheDocument();
  frames += 15;
  drops += 1;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText("15.0 fps")).toBeInTheDocument();
  expect(screen.getByText("Dropped 1 in 10 s · 6 since connecting (5.0%)")).toBeInTheDocument();
  // Ten seconds on, the drop has left the recent window.
  for (let i = 0; i < 11; i++) {
    frames += 15;
    await act(() => vi.advanceTimersByTimeAsync(1000));
  }
  expect(screen.getByText("Dropped 0 in 10 s · 6 since connecting (2.1%)")).toBeInTheDocument();
  generation++;
  frames = 9000;
  drops = 0;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText("— fps")).toBeInTheDocument();
  expect(screen.getByText("Dropped — in 10 s · 0 since connecting (0.0%)")).toBeInTheDocument();
  drops = 1;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByText("Dropped 1 in 10 s · 1 since connecting (<0.1%)")).toBeInTheDocument();
  unmount();
  probe.mockClear();
  await vi.advanceTimersByTimeAsync(1000);
  expect(probe).not.toHaveBeenCalled();
});

it("shows how far behind an MSE tile plays and means to play", async () => {
  vi.useFakeTimers();
  const element = document.createElement("video");
  Object.defineProperty(element, "buffered", { value: { length: 1, start: () => 0, end: () => 12.25 } });
  element.currentTime = 11.2;
  const probe = vi.fn(() => ({ transport: "MSE", status: "connected" as const, generation: 1, fallback: true, target: 1.13 }));
  render(<TileDiagnostics video={{ current: element }} player={{ current: { connection: probe, frames: async () => undefined } }} stream="example_sub" state="playing" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText("MSE fallback · connected")).toBeInTheDocument();
  expect(screen.getByText("1.1 s behind · aiming for 1.1 s")).toBeInTheDocument();
  // Without counters there is nothing to say about dropped frames.
  expect(screen.queryByText(/Dropped/)).not.toBeInTheDocument();
});

it("says a tile with no connection is offline", async () => {
  vi.useFakeTimers();
  const element = document.createElement("video");
  const probe = vi.fn(() => ({ transport: undefined, status: undefined, generation: 3, fallback: false, target: undefined }));
  render(<TileDiagnostics video={{ current: element }} player={{ current: { connection: probe, frames: async () => ({ shown: 1, dropped: 0 }) } }} stream="example_sub" state="retrying" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText("Offline")).toBeInTheDocument();
  expect(screen.queryByText(/Dropped/)).not.toBeInTheDocument();
});
