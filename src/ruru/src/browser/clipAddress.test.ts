import { afterEach, expect, it, vi } from "vitest";
import { clipAddress } from "./incidentData";

const yard = { at: 110, until: 130, camera: "yard", what: "Person" };

afterEach(() => vi.useRealTimers());

it("asks Frigate again for a clip that was opened before all of it was saved", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const opened = (after: number) => {
    vi.setSystemTime((130 + after) * 1000);
    return clipAddress("1-a", yard, 130);
  };
  const first = opened(2);
  expect(opened(3), "the check and the player share one").toBe(first);
  const again = opened(22);
  const whole = opened(65);
  expect(new Set([first, again, whole]).size).toBe(3);
  expect(opened(900)).toBe(whole);
});
