import { expect, it } from "vitest";
import { incidentItem } from "../test/incidents";
import { canWait, ofKind, toCheck } from "./checks";

it.each([
  ["live and harmless so far", { ended: null, threat: "none" }, true, false],
  ["over and harmless", { threat: "low" }, false, true],
  ["over, and never judged", { threat: null }, true, false],
  ["over, with a threat", { threat: "high" }, true, false],
  ["answered", { threat: "high", response: "dismissed" }, false, false],
  ["made to look back", { threat: "high", recent: true }, false, false],
] as const)("knows whether one that is %s must be checked", (_, more, check, wait) => {
  const item = incidentItem(more);
  expect(toCheck(item)).toBe(check);
  expect(canWait(item)).toBe(wait);
  expect(ofKind("check", item)).toBe(check);
  expect(ofKind("all", item)).toBe(true);
  expect(ofKind("alarm", item)).toBe(false);
});
