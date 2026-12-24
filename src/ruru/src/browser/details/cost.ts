import type { IncidentCost } from "../../app/api";

export interface Figure {
  value: string;
  label: string;
}

function amounts(roundingMode: "floor" | "halfExpand") {
  const cents = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false, roundingMode });
  const less = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 1, roundingMode });
  const short = new Intl.NumberFormat("en-US", { notation: "compact", roundingMode });
  return {
    dollars: (cost: number) => `$${cost > 0 && cost < 0.01 ? less.format(cost) : cents.format(cost)}`,
    counted: (tokens: number) => short.format(tokens),
  };
}

const nearest = amounts("halfExpand");
const below = amounts("floor");

export function costOf({ recorded, cost, tokens, atLeast }: IncidentCost): Figure[] | string {
  if (!recorded) return "Not recorded";
  if (tokens === 0) return atLeast ? "Not known" : "The AI was not used";
  const { dollars, counted } = atLeast ? below : nearest;
  const price = cost === null ? { value: "No price", label: "Not reported" } : { value: dollars(cost), label: atLeast ? "At least" : "Estimated" };
  const word = tokens === 1 ? "Token" : "Tokens";
  return [price, { value: counted(tokens), label: atLeast ? `${word}, at least` : word }];
}
