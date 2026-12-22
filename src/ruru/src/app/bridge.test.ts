import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectBrowser, fileReady, Gone, inBrowser, invoke, resetBridge, signedInBrowsers, signIn, signOut, signOutBrowser, SignedOut, Unreachable } from "./bridge";
import { mockCommands } from "../test/mockCommands";

const answer = (body: string, status = 200) => new Response(body, { status });

describe("the bridge in Ruru's window", () => {
  it("calls Tauri", async () => {
    const calls = mockCommands({ fake_update: () => "9.9.9" });
    expect(inBrowser()).toBe(false);
    expect(await invoke("fake_update")).toBe("9.9.9");
    expect(calls).toEqual([{ cmd: "fake_update", payload: {} }]);
  });
});

describe("the bridge in a browser", () => {
  const fetching = vi.fn<typeof fetch>();
  const onSignedOut = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetching);
    connectBrowser(onSignedOut);
  });
  afterEach(() => {
    resetBridge();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("posts the command and its arguments, and returns the answer", async () => {
    fetching.mockResolvedValue(answer('{"a":1}'));
    expect(await invoke("save_frigate_url", { url: "http://f" })).toEqual({ a: 1 });
    const [path, init] = fetching.mock.calls[0];
    expect(path).toBe("/api/command/save_frigate_url");
    expect(init).toMatchObject({ method: "POST", body: '{"url":"http://f"}' });
  });

  it("asks for a file's first byte to learn whether it is there", async () => {
    fetching.mockResolvedValueOnce(answer("x", 206));
    await fileReady("/files/1-a/clip-0-0-yard.mp4");
    expect(fetching.mock.calls[0]).toMatchObject(["/files/1-a/clip-0-0-yard.mp4", { headers: { Range: "bytes=0-0" } }]);
    fetching.mockResolvedValueOnce(answer("It is gone.", 410));
    await expect(fileReady("/files/1-a/clip-0-0-yard.mp4")).rejects.toThrow(new Gone("It is gone."));
    fetching.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(fileReady("/files/1-a/clip-0-0-yard.mp4")).rejects.toThrow(Unreachable);
  });

  it("rejects with the server's message", async () => {
    fetching.mockResolvedValue(answer("It broke.", 422));
    await expect(invoke("get_settings")).rejects.toThrow("It broke.");
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("says when the password is needed again", async () => {
    fetching.mockResolvedValue(answer("Sign in first.", 401));
    await expect(invoke("get_settings")).rejects.toBeInstanceOf(SignedOut);
    expect(onSignedOut).toHaveBeenCalledOnce();
  });

  it("says when Ruru can't be reached, itself or behind its proxy", async () => {
    fetching.mockRejectedValueOnce(new TypeError("failed"));
    await expect(invoke("get_settings")).rejects.toBeInstanceOf(Unreachable);
    fetching.mockResolvedValueOnce(answer("", 502));
    await expect(invoke("get_settings")).rejects.toBeInstanceOf(Unreachable);
  });

  it("signs in and out, with the reason when the password is wrong", async () => {
    fetching.mockResolvedValueOnce(answer("The password is not right.", 401));
    await expect(signIn("no", false)).rejects.toThrow("The password is not right.");
    fetching.mockResolvedValue(answer("null"));
    await signIn("yes", true);
    await signOut();
    expect(fetching.mock.calls.map(([path]) => path)).toEqual(["/api/sign-in", "/api/sign-in", "/api/sign-out"]);
    expect(fetching.mock.calls[1][1]?.body).toBe('{"password":"yes","keep":true}');
  });

  it("is signed out when its session had already ended, but not when signing out failed", async () => {
    fetching.mockResolvedValueOnce(answer("Sign in first.", 401));
    await signOut();
    fetching.mockResolvedValueOnce(answer("Ruru couldn’t save this.", 500));
    await expect(signOut()).rejects.toThrow("Ruru couldn’t save this.");
  });

  it("lists the browsers and signs another out", async () => {
    fetching.mockImplementation(async () => answer("[]"));
    expect(await signedInBrowsers()).toEqual([]);
    expect(await signOutBrowser("abc")).toEqual([]);
    expect(fetching.mock.calls.map(([path, init]) => [path, init?.body])).toEqual([
      ["/api/browsers", "{}"],
      ["/api/sign-out-browser", '{"id":"abc"}'],
    ]);
  });
});
