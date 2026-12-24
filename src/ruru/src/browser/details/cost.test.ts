import { describe, expect, it } from "vitest";
import type { IncidentCost } from "../../app/api";
import { costOf } from "./cost";

const cost: IncidentCost = { recorded: true, cost: 0.0312, tokens: 21_000, atLeast: false, questions: 2 };

const said = (more: Partial<IncidentCost>) => {
  const found = costOf({ ...cost, ...more });
  return typeof found === "string" ? found : found.map(({ value, label }) => `${label}: ${value}`).join(", ");
};

describe("what the AI cost", () => {
  it.each<[Partial<IncidentCost>, string]>([
    [{}, "Estimated: $0.03, Tokens: 21K"],
    [{ cost: 1.5, tokens: 1_234_567 }, "Estimated: $1.50, Tokens: 1.2M"],
    [{ cost: 0.0042, tokens: 640 }, "Estimated: $0.004, Tokens: 640"],
    [{ cost: 0 }, "Estimated: $0.00, Tokens: 21K"],
    [{ cost: 0.0399, tokens: 21_900 }, "Estimated: $0.04, Tokens: 22K"],
  ])("rounds %o to the nearest", (given, text) => expect(said(given)).toBe(text));

  it.each<[Partial<IncidentCost>, string]>([
    [{}, "At least: $0.03, Tokens, at least: 21K"],
    [{ cost: 0.0399, tokens: 21_900 }, "At least: $0.03, Tokens, at least: 21K"],
    [{ cost: 0.0049, tokens: 999 }, "At least: $0.004, Tokens, at least: 999"],
    [{ cost: 0.29, tokens: 1000 }, "At least: $0.29, Tokens, at least: 1K"],
    [{ cost: 0.029999999, tokens: 1_290_000 }, "At least: $0.02, Tokens, at least: 1.2M"],
    [{ cost: 0.001, tokens: 999_999 }, "At least: $0.001, Tokens, at least: 999K"],
    [{ cost: 1.999, tokens: 9_999 }, "At least: $1.99, Tokens, at least: 9.9K"],
    [{ cost: 0 }, "At least: $0.00, Tokens, at least: 21K"],
    [{ cost: null, tokens: 1 }, "Not reported: No price, Token, at least: 1"],
    [{ cost: null, tokens: 0 }, "Not known"],
  ])("never says more than is known of %o", (given, text) => expect(said({ ...given, atLeast: true })).toBe(text));

  it.each<[Partial<IncidentCost>, string]>([
    [{ cost: null }, "Not reported: No price, Tokens: 21K"],
    [{ cost: null, tokens: 0, questions: 0 }, "The AI was not used"],
    [{ recorded: false, cost: null, tokens: 0, questions: 0 }, "Not recorded"],
  ])("says what is missing from %o", (given, text) => expect(said(given)).toBe(text));
});
