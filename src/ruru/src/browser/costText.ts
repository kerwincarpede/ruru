import type { IncidentCost } from "../app/api";

function amounts(roundingMode: "floor" | "halfExpand") {
  const cents = new Intl.NumberFormat("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false,
    roundingMode,
  });
  const less = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 1, roundingMode });
  const short = new Intl.NumberFormat("en-US", { notation: "compact", roundingMode });
  return {
    dollars: (cost: number) => `$${cost > 0 && cost < 0.01 ? less.format(cost) : cents.format(cost)}`,
    counted: (tokens: number) => `${short.format(tokens)} ${tokens === 1 ? "token" : "tokens"}`,
  };
}

const nearest = amounts("halfExpand");
const below = amounts("floor");

export function costText({ recorded, cost, tokens, atLeast }: IncidentCost): string {
  if (!recorded) return "Not recorded";
  if (tokens === 0) return atLeast ? "not known" : "none";
  const { dollars, counted } = atLeast ? below : nearest;
  if (cost === null) return `not reported, ${atLeast ? "at least " : ""}${counted(tokens)}`;
  return `${atLeast ? "at least" : "about"} ${dollars(cost)}, ${counted(tokens)}`;
}
