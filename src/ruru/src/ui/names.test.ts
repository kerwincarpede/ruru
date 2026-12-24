import { describe, expect, it } from "vitest";
import { fitWords, shorten, whole, type Words } from "./names";

const names = ["Back yard right", "Back yard right 2", "Back yard", "Driveway", "Driveway person sensor", "Front door", "Front door motion"];
const others = new Set(names);
const upTo = (length: number) => (text: string) => text.length <= length;
const fit = (words: Words, length: number) => fitWords(words, others, upTo(length));

describe("a name that does not fit", () => {
  it("is cut in the middle, so its end still tells it apart", () => {
    expect(shorten("Driveway person sensor", 13, others)).toBe("Drivew…sensor");
    expect(fit({ names: ["Back yard right 2"] }, 12)).toBe("Back y…ght 2");
  });

  it("is cut between words when enough of it is left", () => {
    const long = "Main gate infrared beam by the road";
    expect(shorten(long, 24, new Set([long]))).toBe("Main … beam by the road");
    expect(shorten(long, 24, new Set([long, "Main light beam by the road"]))).toBe("Main gate … by the road");
  });

  it("never reads like another one, at any length", () => {
    for (let length = 4; length < 24; length += 1) {
      const cuts = names.map((name) => fit({ names: [name] }, length)).filter((text) => text !== null);
      expect(new Set(cuts).size).toBe(cuts.length);
    }
  });

  it("stays whole when no cut would be its own", () => {
    expect(fitWords({ names: ["Pool A"] }, new Set(["Pool A", "Pool BA", "Pool CA"]), upTo(5))).toBeNull();
  });
});

describe("a line with names in it", () => {
  it("is whole when it fits", () => {
    const words = { before: "Alarm: ", names: ["Front door", "Driveway"], after: "" };
    expect(whole(words)).toBe("Alarm: Front door and Driveway");
    expect(fit(words, 30)).toBe("Alarm: Front door and Driveway");
  });

  it("keeps its other words and cuts the names", () => {
    expect(fit({ before: "Alarm: ", names: ["Driveway person sensor"] }, 20)).toBe("Alarm: Drivew…sensor");
    expect(fit({ names: ["Driveway person sensor"], after: " and 2 more" }, 24)).toBe("Drivew…sensor and 2 more");
  });

  it("cuts both of two names between words, or names the first and counts the other", () => {
    expect(fit({ names: ["Main gate beam by the road", "Front door beam by the path"] }, 41)).toMatch(/^Main .*… .* and Front .*… .*path$/);
    expect(fit({ names: ["Back door", "Kitchen motion"] }, 22)).toBe("Back door +1");
    expect(fit({ names: ["Front door motion", "Driveway person sensor"] }, 12)).toBe("Fron…tion +1");
  });
});
