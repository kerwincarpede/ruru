import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentItem, Verdict } from "../app/api";
import { answered, APART_MS, createAnswers, TURN_MS, UNDO_MS } from "./answers";

const sent = vi.hoisted(() => vi.fn<(id: string, verdict: Verdict) => Promise<unknown>>());
vi.mock("../app/api", () => ({ respondToIncident: sent }));

const item = (id: string, more: Partial<IncidentItem> = {}): IncidentItem => ({ id, title: `Cat ${id}`, started: 0, ended: 1, recent: false, cameras: [], threat: "none", picture: null, summary: "", response: null, doing: null, startedBy: { kind: "camera", camera: null, mode: null, sensors: [] }, alarms: [], moments: [], ...more });
const [a, b, c] = [item("a"), item("b"), item("c")];

function begin(items = [a, b, c]) {
  const answers = createAnswers();
  answers.saw(items);
  return answers;
}
function later() {
  let done = () => {};
  let fail = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = () => reject(new Error("No"));
  });
  return { promise, done, fail };
}
const states = (answers: ReturnType<typeof createAnswers>) => Object.fromEntries([...answers.given()].map(([id, { state }]) => [id, state]));
const apart = () => vi.advanceTimersByTimeAsync(APART_MS);

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  sent.mockReset().mockResolvedValue({});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("answers that can be undone", () => {
  it("shows an answer at once, and sends it when undo is over", async () => {
    const answers = begin();
    answers.give([a], "dismissed");
    expect(answered([a, b], answers.given()).map(({ response }) => response)).toEqual(["dismissed", null]);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(sent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.mock.calls).toEqual([["a", "dismissed"]]);
    expect(states(answers)).toEqual({ a: "saved" });
    expect(window.localStorage).toHaveLength(0);
  });

  it("sends nothing that was undone, one by one or the last together", async () => {
    const answers = begin();
    answers.give([a], "confirmed");
    answers.undo(["a"]);
    await apart();
    answers.give([a], "dismissed");
    await apart();
    answers.give([b, c], "dismissed");
    expect(answers.undoLast()).toBe(true);
    expect(states(answers)).toEqual({ a: "held" });
    answers.undo(["b"]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(sent.mock.calls).toEqual([["a", "dismissed"]]);
    expect(answers.undoLast()).toBe(false);
  });

  it("ignores a second tap that lands on the next one", async () => {
    const answers = begin();
    expect(answers.give([a], "dismissed")).toBe(true);
    expect(answers.give([b], "dismissed")).toBe(false);
    await apart();
    expect(answers.give([b], "dismissed")).toBe(true);
  });

  it("offers the newest answer to undo, then the one before it", async () => {
    const answers = begin();
    answers.give([a], "dismissed");
    await apart();
    answers.give([b, c], "confirmed");
    expect(answers.newest()).toMatchObject({ ids: ["b", "c"], verdict: "confirmed" });
    answers.undo(["b", "c"]);
    expect(answers.newest()).toMatchObject({ ids: ["a"], verdict: "dismissed" });
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(answers.newest()).toBeNull();
  });

  it("keeps one that was not saved for the next visit, and sends it only when asked", async () => {
    sent.mockRejectedValue(new Error("No"));
    const first = begin();
    first.give([a], "dismissed");
    first.give([b], "dismissed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    sent.mockReset().mockResolvedValue({});
    const next = begin();
    expect(states(next)).toEqual({ a: "failed" });
    expect(answered([a], next.given())[0].response).toBeNull();
    await vi.advanceTimersByTimeAsync(5 * UNDO_MS);
    expect(sent).not.toHaveBeenCalled();
    await next.again();
    expect(sent.mock.calls).toEqual([["a", "dismissed"]]);
  });

  it("lets one that can't be saved go", async () => {
    sent.mockRejectedValue(new Error("No"));
    const answers = begin();
    answers.give([a], "dismissed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    answers.giveUp();
    expect(states(answers)).toEqual({});
    expect(window.localStorage).toHaveLength(0);
  });

  it("knows when an answer was not saved, and tries again", async () => {
    const answers = begin();
    sent.mockRejectedValueOnce(new Error("no")).mockRejectedValueOnce(new Error("no"));
    answers.give([a, b], "dismissed");
    await answers.flush();
    expect(states(answers)).toEqual({ a: "failed", b: "failed" });
    expect(answered([a], answers.given())[0].response).toBeNull();
    await answers.again();
    expect(states(answers)).toEqual({ a: "saved", b: "saved" });
  });

  it("does not repeat an answer that came from elsewhere", async () => {
    const answers = begin();
    answers.give([a, b], "dismissed");
    answers.saw([{ ...a, response: "dismissed" }, { ...b, response: "confirmed" }]);
    await answers.flush();
    expect(sent.mock.calls).toEqual([["b", "dismissed"]]);
  });

  it("forgets what is saved once the list knows it", async () => {
    const answers = begin();
    answers.give([a, b], "dismissed");
    await answers.flush();
    answers.saw([{ ...a, response: "dismissed" }, b]);
    answers.forget();
    expect(states(answers)).toEqual({ b: "saved" });
  });
});

describe("answers when the page closes", () => {
  it("keeps them for the next visit, still to be undone", async () => {
    begin().give([a, b], "dismissed");
    vi.clearAllTimers();
    const next = begin([a, { ...b, response: "dismissed" }]);
    expect(states(next)).toEqual({ a: "held" });
    await vi.advanceTimersByTimeAsync(UNDO_MS + TURN_MS);
    expect(sent.mock.calls).toEqual([["a", "dismissed"]]);
    expect(states(next)).toEqual({ a: "saved" });
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    begin([a, { ...b, response: "dismissed" }]);
    expect(window.localStorage).toHaveLength(0);
  });

  it("asks before an old answer replaces one that was given since", async () => {
    begin().give([a, b], "dismissed");
    vi.clearAllTimers();
    vi.setSystemTime(Date.now() + 60_000);
    const next = begin([a, { ...b, response: "confirmed" }]);
    expect(states(next)).toEqual({ a: "held", b: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.mock.calls).toEqual([["a", "dismissed"]]);
  });

  it("still says that a changed answer was not saved", async () => {
    const fine = { ...a, response: "dismissed" as const };
    sent.mockRejectedValueOnce(new Error("No"));
    begin([fine]).give([fine], "confirmed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(states(begin([fine]))).toEqual({ a: "failed" });
    begin([{ ...a, response: "confirmed" }]);
    expect(window.localStorage).toHaveLength(0);
  });

  it("copes with a browser that keeps nothing", async () => {
    window.localStorage.setItem("ruru.answers", "{broken");
    expect(states(begin())).toEqual({});
    const refuse = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    const answers = begin();
    answers.give([a], "dismissed");
    await answers.flush();
    expect(sent).toHaveBeenCalledOnce();
  });
});

describe("an answer that is changed", () => {
  it("is sent after the first, which was still on its way", async () => {
    const first = later();
    sent.mockReturnValueOnce(first.promise);
    const answers = begin();
    answers.give([a], "dismissed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    answers.give([a], "confirmed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(sent).toHaveBeenCalledOnce();
    first.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.mock.calls).toEqual([
      ["a", "dismissed"],
      ["a", "confirmed"],
    ]);
    expect(states(answers)).toEqual({ a: "saved" });
  });

  it("keeps its time to undo when the first arrives meanwhile", async () => {
    const first = later();
    sent.mockReturnValueOnce(first.promise);
    const answers = begin();
    answers.give([a], "dismissed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    answers.give([a], "confirmed");
    first.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(states(answers)).toEqual({ a: "held" });
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(sent.mock.calls.at(-1)).toEqual(["a", "confirmed"]);
  });

  it("is sent when it is changed back before the list was read again", async () => {
    const fine = { ...a, response: "dismissed" as const };
    const answers = begin([fine]);
    answers.give([fine], "confirmed");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    answers.give([fine], "dismissed");
    await answers.flush();
    expect(sent.mock.calls).toEqual([
      ["a", "confirmed"],
      ["a", "dismissed"],
    ]);
  });
});

describe("answers in two pages", () => {
  it("leaves an answer to the page that can undo it", async () => {
    const one = begin();
    one.give([a], "dismissed");
    const two = begin();
    expect(states(two)).toEqual({ a: "held" });
    await two.flush();
    expect(sent).not.toHaveBeenCalled();
    one.undo(["a"]);
    await vi.advanceTimersByTimeAsync(2 * UNDO_MS);
    expect(sent).not.toHaveBeenCalled();
    expect(states(two)).toEqual({});
  });

  it("follows what the other page undid", () => {
    const one = begin();
    one.give([a], "dismissed");
    const two = begin();
    one.undo(["a"]);
    two.follow();
    expect(states(two)).toEqual({});
  });

  it("keeps the answers of both", async () => {
    const [one, two] = [begin(), begin()];
    one.give([a], "dismissed");
    two.give([b], "confirmed");
    vi.clearAllTimers();
    expect(states(begin())).toEqual({ a: "held", b: "held" });
    await one.flush();
    expect(states(begin())).toEqual({ b: "held" });
  });

  it("sends all and keeps nothing when signing out", async () => {
    begin().give([a], "dismissed");
    const two = begin();
    await two.leave();
    expect(sent.mock.calls).toEqual([["a", "dismissed"]]);
    two.clear();
    expect(window.localStorage).toHaveLength(0);
  });
});
