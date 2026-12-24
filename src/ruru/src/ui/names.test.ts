import { describe, expect, it } from "vitest";
import { fitWords, shorten, whole, wordCuts, type Words } from "./names";

const names = ["Back yard right", "Back yard right 2", "Back yard", "Driveway", "Driveway person sensor", "Front door", "Front door motion"];
const others = new Set(names);
const upTo = (length: number) => (text: string) => text.length <= length;
const fit = (words: Words, length: number) => fitWords(words, others, upTo(length));

describe("a name that does not fit", () => {
  it("is cut between words, keeping as much of it as fits", () => {
    const long = "Main gate infrared beam by the road";
    expect(wordCuts("Main gate beam", new Set())).toEqual(["Main … beam", "Main gate …", "Main …"]);
    expect(shorten(long, 24, new Set([long]))).toBe("Main gate … by the road");
    expect(shorten("Back yard right 2", 12, others)).toBe("Back … 2");
  });

  it("is never cut to few enough words to be another one", () => {
    expect(wordCuts("Back yard right 2", others)).toEqual(["Back … right 2", "Back yard … 2", "Back … 2"]);
    expect(wordCuts("Main gate beam 1", new Set(["Main gate beam 2"]))).not.toContain("Main gate …");
  });

  it("is cut inside a word only when no cut between words fits", () => {
    expect(shorten("Driveway person sensor", 13, others)).toBe("Drivew…sensor");
    expect(fit({ names: ["Intercommunication"] }, 9)).toBe("Inte…tion");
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
    expect(fit({ before: "Alarm: ", names: ["Main gate infrared beam"], after: " and 2 more" }, 34)).toBe("Alarm: Main gate … beam and 2 more");
    expect(fit({ before: "Alarm: ", names: ["Driveway person sensor"] }, 20)).toBe("Alarm: Drivew…sensor");
    expect(fit({ names: ["Driveway person sensor"], after: " and 2 more" }, 24)).toBe("Drivew…sensor and 2 more");
  });

  it("cuts both of two names between words, or names the first and counts the other", () => {
    expect(fit({ names: ["Main gate beam by the road", "Front door beam by the path"] }, 41)).toMatch(/^Main .*… .* and Front .*… .*path$/);
    expect(fit({ names: ["Back door", "Kitchen motion"] }, 22)).toBe("Back door +1");
    expect(fit({ names: ["Front door motion", "Driveway person sensor"] }, 12)).toBe("Fron…tion +1");
  });
});
