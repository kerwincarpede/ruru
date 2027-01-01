import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSettings } from "./api";
import { CHANGES_RETRY_MS, connectBrowser, fileReady, Gone, inBrowser, invoke, invokeKept, onIncidentChange, openSession, resetBridge, signIn, signInWithCode, signOut, SignedOut, Unreachable } from "./bridge";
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

  describe("for something it asks for again and again", () => {
    const stamped = (body: string | null, stamp: string, status = 200) => new Response(body, { status, headers: { "Ruru-Stamp": stamp } });
    const sent = () => fetching.mock.calls.map(([, init]) => new Headers(init?.headers).get("Ruru-Known"));

    it("says which answer it has, and uses that when nothing changed", async () => {
      fetching.mockResolvedValueOnce(stamped("[1]", "one")).mockResolvedValueOnce(stamped(null, "one", 204)).mockResolvedValueOnce(stamped("[2]", "two")).mockResolvedValueOnce(stamped(null, "two", 204));
      const answers = [];
      for (let turn = 0; turn < 4; turn += 1) answers.push(await invokeKept("security_incidents"));
      expect(answers).toEqual([[1], [1], [2], [2]]);
      expect(sent()).toEqual(["", "one", "one", "two"]);
    });

    it("asks for the settings in the same way", async () => {
      fetching.mockResolvedValueOnce(stamped('{"fullScreen":true}', "one")).mockResolvedValueOnce(stamped(null, "one", 204));
      expect([await getSettings(), await getSettings()]).toEqual([{ fullScreen: true }, { fullScreen: true }]);
      expect(sent()).toEqual(["", "one"]);
    });

    it("keeps the answers about each incident apart, and only a few", async () => {
      fetching.mockImplementation(async (_, init) => stamped(init?.body as string, `of ${init?.body}`));
      for (const id of ["a", "b", "a", "c", "d", "e", "a", "b"]) expect(await invokeKept("security_incident", { id })).toEqual({ id });
      expect(sent()).toEqual(["", "", 'of {"id":"a"}', "", "", "", 'of {"id":"a"}', ""]);
    });

    it("works with a Ruru that gives no stamps, and when an answer takes long", async () => {
      fetching.mockImplementation(async () => answer("[1]"));
      await invokeKept("security_incidents");
      expect(await invokeKept("security_incidents")).toEqual([1]);
      fetching.mockReset();
      fetching.mockResolvedValueOnce(answer('{"work":"a"}', 202)).mockResolvedValueOnce(answer("[2]")).mockResolvedValueOnce(answer("[3]"));
      expect(await invokeKept("security_incidents")).toEqual([2]);
      expect(await invokeKept("security_incidents")).toEqual([3]);
      expect(sent()).toEqual(["", null, ""]);
    });

    it("forgets them with the sign-in", async () => {
      fetching.mockResolvedValueOnce(stamped("[1]", "one")).mockResolvedValueOnce(answer("Sign in first.", 401)).mockResolvedValueOnce(stamped("[1]", "one"));
      await invokeKept("security_incidents");
      await expect(invokeKept("security_incidents")).rejects.toThrow(SignedOut);
      await invokeKept("security_incidents");
      expect(sent()).toEqual(["", "one", ""]);
    });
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

  it("sends the password with a command that needs it, and stays signed in when it is wrong", async () => {
    fetching.mockResolvedValueOnce(answer("The password is not right.", 403));
    await expect(invoke("set_host_reboot", { enabled: true }, "no")).rejects.toThrow("The password is not right.");
    const [path, init] = fetching.mock.calls[0];
    expect(path).toBe("/api/confirmed/set_host_reboot");
    expect(init?.body).toBe('{"password":"no","args":{"enabled":true}}');
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("asks again for the answer to slow work", async () => {
    fetching.mockResolvedValueOnce(answer('{"work":"a"}', 202)).mockResolvedValueOnce(answer('{"work":"b"}', 202)).mockResolvedValueOnce(answer('"done"'));
    expect(await invoke("security_report", { id: "1" })).toBe("done");
    expect(fetching.mock.calls.slice(1).map(([path, init]) => [path, init?.body])).toEqual([
      ["/api/work", '{"id":"a"}'],
      ["/api/work", '{"id":"b"}'],
    ]);
  });

  it("asks for slow work again when the connection drops", async () => {
    vi.useFakeTimers();
    fetching.mockResolvedValueOnce(answer('{"work":"a"}', 202)).mockRejectedValueOnce(new TypeError("failed")).mockResolvedValueOnce(answer("", 502)).mockResolvedValueOnce(answer('"done"'));
    const asked = invoke("security_report", { id: "1" });
    await vi.runAllTimersAsync();
    expect(await asked).toBe("done");
    expect(fetching).toHaveBeenCalledTimes(4);

    fetching.mockResolvedValueOnce(answer('{"work":"a"}', 202)).mockRejectedValue(new TypeError("failed"));
    const lost = expect(invoke("security_report", { id: "1" })).rejects.toBeInstanceOf(Unreachable);
    await vi.runAllTimersAsync();
    await lost;
    vi.useRealTimers();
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

  it("says who this browser is for, or that a link or code no longer works", async () => {
    fetching.mockImplementation(async () => answer('{"name":"Sam","access":"incident"}'));
    expect(await openSession("1000-ab", "abc")).toEqual({ name: "Sam", access: "incident" });
    expect(fetching.mock.calls.map(([path, init]) => [path, init?.body])).toEqual([["/api/session", '{"incident":"1000-ab","code":"abc"}']]);
    fetching.mockImplementation(async () => answer("This link has expired.", 410));
    await expect(openSession("1000-ab", "abc")).rejects.toBeInstanceOf(Gone);
    await expect(signInWithCode("abc")).rejects.toThrow("This link has expired.");
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe("hearing of changes", () => {
  class FakeSource {
    static readonly CLOSED = 2;
    static made: FakeSource[] = [];
    onmessage = () => {};
    onerror = () => {};
    readyState = 1;
    constructor(readonly url: string) {
      FakeSource.made.push(this);
    }
    close() {
      this.readyState = 2;
    }
  }
  const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve));
  beforeEach(() => {
    FakeSource.made = [];
    vi.stubGlobal("EventSource", FakeSource);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("asks once for everyone who listens, and stops after the last", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const stopFirst = onIncidentChange(first);
    const stopSecond = onIncidentChange(second);
    expect(FakeSource.made.map(({ url }) => url)).toEqual(["/changes"]);
    const [source] = FakeSource.made;
    source.onmessage();
    stopFirst();
    source.onmessage();
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 2]);
    stopSecond();
    const stopNext = onIncidentChange(first);
    await settle();
    expect(source.readyState).toBe(1);
    stopNext();
    await settle();
    expect(source.readyState).toBe(2);
  });

  it("asks again a while after a refusal, and leaves a drop to the browser", async () => {
    vi.useFakeTimers();
    const stop = onIncidentChange(vi.fn());
    const [source] = FakeSource.made;
    source.onerror();
    vi.advanceTimersByTime(CHANGES_RETRY_MS);
    expect(FakeSource.made).toHaveLength(1);
    source.close();
    source.onerror();
    vi.advanceTimersByTime(CHANGES_RETRY_MS - 1);
    expect(FakeSource.made).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSource.made).toHaveLength(2);
    stop();
    await settle();
  });

  it("rests while the page is out of view", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const stop = onIncidentChange(vi.fn());
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSource.made[0].readyState).toBe(2);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSource.made).toHaveLength(2);
    stop();
    await settle();
  });
});
