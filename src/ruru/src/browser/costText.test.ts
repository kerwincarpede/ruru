import { describe, expect, it } from "vitest";
import type { IncidentCost } from "../app/api";
import { costText } from "./costText";

const cost: IncidentCost = { recorded: true, cost: 0.0312, tokens: 21_000, atLeast: false, questions: 2 };

describe("what the AI cost", () => {
  it.each<[Partial<IncidentCost>, string]>([
    [{}, "about $0.03, 21K tokens"],
    [{ cost: 1.5, tokens: 1_234_567 }, "about $1.50, 1.2M tokens"],
    [{ cost: 0.0042, tokens: 640 }, "about $0.004, 640 tokens"],
    [{ cost: 0 }, "about $0.00, 21K tokens"],
    [{ atLeast: true }, "at least $0.03, 21K tokens"],
    [{ cost: 0.0399, tokens: 21_900 }, "about $0.04, 22K tokens"],
    [{ cost: 0.0399, tokens: 21_900, atLeast: true }, "at least $0.03, 21K tokens"],
    [{ cost: 0.0049, tokens: 999, atLeast: true }, "at least $0.004, 999 tokens"],
    [{ cost: 0.29, tokens: 1000, atLeast: true }, "at least $0.29, 1K tokens"],
    [{ cost: 0.029999999, tokens: 1_290_000, atLeast: true }, "at least $0.02, 1.2M tokens"],
    [{ cost: 0.001, tokens: 999_999, atLeast: true }, "at least $0.001, 999K tokens"],
    [{ cost: 1.999, tokens: 9_999, atLeast: true }, "at least $1.99, 9.9K tokens"],
    [{ cost: 0, atLeast: true }, "at least $0.00, 21K tokens"],
    [{ cost: null }, "not reported, 21K tokens"],
    [{ cost: null, tokens: 1, atLeast: true }, "not reported, at least 1 token"],
    [{ cost: null, tokens: 0, atLeast: true }, "not known"],
    [{ cost: null, tokens: 0, questions: 0 }, "none"],
    [{ recorded: false, cost: null, tokens: 0, questions: 0 }, "Not recorded"],
  ])("%o reads %s", (given, text) => {
    expect(costText({ ...cost, ...given })).toBe(text);
  });
});
