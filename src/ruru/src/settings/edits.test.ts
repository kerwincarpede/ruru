import { describe, expect, it } from "vitest";
import { onto, unedited } from "./edits";

const saved = { days: 30, cameras: ["a", "b"], broker: { host: "one", password: "" } };

describe("onto", () => {
  it("keeps what was edited and takes the rest from the newest settings", () => {
    const edits = { ...unedited(saved), draft: { ...saved, days: 60 } };
    const newest = { ...saved, days: 20, cameras: ["a"] };
    expect(onto(edits, newest)).toEqual({ draft: { ...newest, days: 60 }, from: { ...newest, days: 30 } });
  });

  it("never mixes fields that belong together", () => {
    const broker = { host: "one", password: "typed" };
    const edits = { ...unedited(saved), draft: { ...saved, broker } };
    expect(onto(edits, { ...saved, broker: { host: "two", password: "" } }).draft.broker).toEqual(broker);
  });

  it("follows again once a field is back to what it was, in any order", () => {
    const edits = { ...unedited(saved), draft: { ...saved, cameras: ["b", "a"] } };
    expect(onto(edits, { ...saved, cameras: [] }).draft.cameras).toEqual([]);
  });

  it("follows again once the edit is saved", () => {
    const sent = { ...saved, days: 60 };
    const settled = onto({ ...unedited(saved), draft: sent }, sent);
    expect(onto(settled, { ...sent, days: 10 }).draft.days).toBe(10);
  });
});
