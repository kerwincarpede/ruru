import { describe, expect, it, vi } from "vitest";
import { registerWorker } from "./worker";

describe("registerWorker", () => {
  it("registers the app's service worker for the whole site", () => {
    const register = vi.fn().mockResolvedValue({});
    registerWorker({ serviceWorker: { register } } as unknown as Navigator);
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("ignores a failed registration", async () => {
    const register = vi.fn().mockRejectedValue(new Error("refused"));
    expect(() => registerWorker({ serviceWorker: { register } } as unknown as Navigator)).not.toThrow();
    await Promise.resolve();
  });

  it("does nothing where service workers are missing", () => {
    expect(() => registerWorker({} as Navigator)).not.toThrow();
  });
});
