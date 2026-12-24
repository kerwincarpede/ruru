import { describe, expect, it } from "vitest";
import type { Activity } from "../app/api";
import { keepUnchanged, objectChip } from "./activity";

describe("objectChip", () => {
  it("names objects as people read them, with a count for more than one", () => {
    expect(objectChip("person", 1)).toBe("Person");
    expect(objectChip("license_plate", 3)).toBe("License plate ×3");
  });
});

describe("keepUnchanged", () => {
  it("keeps the cameras whose activity is the same", () => {
    const quiet = () => ({ motion: false, objects: { person: 1 }, review: "none" as const });
    const before: Activity = { a: quiet(), b: quiet(), c: quiet(), d: quiet(), gone: quiet() };
    const next: Activity = { a: quiet(), b: { ...quiet(), motion: true }, c: { ...quiet(), objects: { person: 2 } }, d: { ...quiet(), objects: {} }, e: quiet() };
    const kept = keepUnchanged(before, next);
    expect(kept).toEqual(next);
    expect(kept.a).toBe(before.a);
    expect(kept.b).toBe(next.b);
    expect(kept.c).toBe(next.c);
    expect(kept.d).toBe(next.d);
  });
});
