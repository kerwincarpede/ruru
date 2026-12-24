import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arrangeIncident } from "./arrange";
import { arrangeDay } from "./arrangeDay";
import { tellDay, type DayStory } from "./day";
import { createBrush, createMovers, cutAt } from "./draw";
import { tellIncident } from "./model";
import { busy, HOUR, room, START } from "../../test/activity";
import { sceneOfDay, sceneOfIncident } from "./scene";
import { incidentDetail } from "../../test/incidents";
import { seen } from "../../test/activity";

const detail = busy(3, 2);
const story = tellIncident(detail, detail, START + 900);
const scene = sceneOfIncident(story, arrangeIncident(story, room(1440, 732, "desk")));

let clears: number;
let dashes: number[][];
const context = () => {
  const nothing = () => {};
  return new Proxy({} as Record<string, unknown>, {
    get: (kept, name: string) => {
      if (name === "clearRect") return () => void (clears += 1);
      if (name === "setLineDash") return (dash: number[]) => void dashes.push(dash);
      if (name === "createRadialGradient") return () => ({ addColorStop: nothing });
      return kept[name] ?? nothing;
    },
    set: (kept, name: string, value) => {
      kept[name] = value;
      return true;
    },
  });
};

beforeEach(() => {
  clears = 0;
  dashes = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context()) as never);
});
afterEach(() => vi.restoreAllMocks());

const make = (still = false) => {
  const canvas = document.createElement("canvas");
  const holder = document.createElement("div");
  return { canvas, holder, brush: createBrush(canvas, holder, still) };
};
const shown = (holder: HTMLElement) => [...holder.children].filter((one) => (one as HTMLElement).style.display !== "none");
const at = (play: number, chosen: ReadonlySet<number> | null = null) => ({ play, wall: 0, chosen });

describe("the canvas", () => {
  it("is painted again only when something has happened", () => {
    const { brush } = make();
    brush.show(scene);
    const { cuts } = scene;
    const middle = (index: number) => cuts[index] + (cuts[index + 1] - cuts[index]) * 0.4;
    const wide = cuts.findIndex((cut, index) => cuts[index + 1] - cut > 0.2);
    brush.draw(at(middle(wide)));
    brush.draw(at(middle(wide) + 0.01));
    expect(clears).toBe(1);
    brush.draw(at(cuts[wide + 1] + 0.001));
    expect(clears).toBe(2);
  });

  it("fits the drawing, and is not made again for the same size", () => {
    const { brush, canvas } = make();
    brush.show(scene);
    expect(canvas.style.width).toBe("1440px");
    canvas.width = 5;
    brush.show({ ...scene });
    expect(canvas.width).toBe(5);
  });

  it("draws nothing before it is shown anything", () => {
    const { brush } = make();
    brush.draw(at(1));
    expect(clears).toBe(0);
  });

  it("finds the part of the story a time is in", () => {
    expect([-1, 0, 1.5, 9].map((play) => cutAt([0, 1, 2], play))).toEqual([0, 1, 2, 3]);
  });
});

describe("the moving light", () => {
  it("moves along a link while it is under way, and is gone after", () => {
    const { brush, holder } = make();
    brush.show(scene);
    const [{ link }] = scene.links;
    const [{ at: arrives, travel }] = link.pulses;
    brush.draw(at(arrives - travel / 2));
    expect(holder.querySelectorAll(".activity-spark").length).toBeGreaterThan(0);
    brush.draw(at(scene.total));
    expect(shown(holder).filter((one) => one.classList.contains("activity-spark"))).toEqual([]);
  });

  it("is never there with reduced motion", () => {
    const { brush, holder } = make(true);
    brush.show(scene);
    for (let play = 0; play < scene.total; play += 0.5) brush.draw(at(play));
    expect(holder.children).toHaveLength(0);
  });

  it("does not pile up over a whole incident", () => {
    const { brush, holder } = make();
    brush.show(scene);
    let most = 0;
    for (let play = 0; play < scene.total; play += 1 / 60) {
      brush.draw(at(play));
      most = Math.max(most, shown(holder).length);
    }
    expect(most).toBeLessThan(120);
  });

  it("keeps running at now while a camera still sees something", () => {
    const going = incidentDetail({ started: START, ended: null, events: [seen("front_door", START, null)] });
    const live = tellIncident(going, going, START + 60);
    const { brush, holder } = make();
    brush.show(sceneOfIncident(live, arrangeIncident(live, room(1440, 732, "desk"))));
    brush.draw(at(live.map.total));
    expect(holder.querySelectorAll(".activity-dot").length).toBeGreaterThan(0);
    expect(holder.querySelector(".activity-bead")).not.toBeNull();
  });

  it("uses each mover again", () => {
    const holder = document.createElement("div");
    const movers = createMovers(holder);
    movers.put("glow alarm", 1, 2, "", 1);
    movers.settle();
    movers.settle();
    expect(shown(holder)).toHaveLength(0);
    movers.put("glow alarm", 3, 4, " scale(2)", 0.5);
    expect(holder.children).toHaveLength(1);
    const [one] = holder.children as unknown as HTMLElement[];
    expect([one.className, one.dataset.tone, one.style.transform, one.style.display, one.style.opacity]).toEqual(["activity-glow", "alarm", "translate(3.0px,4.0px) scale(2)", "", "0.5"]);
    movers.clear();
    expect(holder.children).toHaveLength(0);
  });
});

describe("a day", () => {
  it("dims the other incidents when one thing is chosen, and sends no light for them", () => {
    const later = busy(1, 1, { id: "later", started: START + HOUR, ended: START + HOUR + 60, response: null, responses: [], threat: null, assessments: [], report: null });
    const day = tellDay([detail, later], (id) => (id === "later" ? later : detail), START + 9 * HOUR) as DayStory;
    const painted = sceneOfDay(day, arrangeDay(day, room(1440, 732, "desk")));
    const { brush, holder } = make();
    brush.show(painted);
    const arrives = day.links.find(({ pulses }) => pulses.length > 0)?.pulses[0].at as number;
    brush.draw(at(arrives - 0.2, new Set([9])));
    expect(shown(holder).filter((one) => one.classList.contains("activity-spark"))).toHaveLength(0);
    brush.draw(at(arrives - 0.2));
    expect(holder.querySelectorAll(".activity-spark").length).toBeGreaterThan(0);
    brush.draw(at(day.map.total));
    expect(dashes.some((dash) => dash.length > 0)).toBe(true);
  });
});
