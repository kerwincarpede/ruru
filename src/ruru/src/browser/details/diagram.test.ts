import { describe, expect, it } from "vitest";
import type { Diagram, DiagramStep } from "../../app/api";
import { drawn, gate, started, tokens } from "../../test/detailsScene";
import { DISC, pictureOf, plan, stepAt, targetOf, wrap, type Box, type Plan, type Point } from "./diagram";

type Kind = Diagram["places"][number]["kind"];
type PlaceLine = [name: string, kind: Kind, column: number, row: number];
type StepLine = [actor: number | null, place: number, seen?: boolean];

const draw = (places: PlaceLine[], steps: StepLine[], actors = 1): Diagram => ({
  places: places.map(([name, kind, column, row]) => ({ name, kind, column, row })),
  actors: Array.from({ length: actors }, (_, actor) => ({ name: `Actor ${actor}`, picture: null })),
  steps: steps.map(([actor, place, seen = true], index) => ({ at: index * 10, actor, place, text: `Step ${index + 1}`, seen, cites: [] })),
});

const PHONE = 358;
const STRAIGHT: PlaceLine[] = [
  ["Street", "outside", 2, 1],
  ["Front gate", "gate", 2, 2],
  ["Driveway", "open", 2, 3],
  ["Garage", "building", 2, 4],
];
const FIVE: PlaceLine[] = [
  ["Street", "outside", 2, 1],
  ["Front gate", "gate", 2, 2],
  ["Driveway", "open", 2, 3],
  ["Garage", "building", 3, 4],
  ["Side path", "open", 1, 4],
];

const meet = (a: Box, b: Box) => a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01;
const inside = (inner: Box, outer: Box) => inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 && inner.x + inner.width <= outer.x + outer.width + 0.01 && inner.y + inner.height <= outer.y + outer.height + 0.01;
const discAt = ({ x, y }: Point): Box => ({ x: x - DISC, y: y - DISC, width: 2 * DISC, height: 2 * DISC });
const pieces = (points: Point[]) => points.slice(1).map((point, index) => [points[index], point] as const);
const boxOf = ([a, b]: readonly [Point, Point], grow = 0): Box => ({ x: Math.min(a.x, b.x) - grow, y: Math.min(a.y, b.y) - grow, width: Math.abs(a.x - b.x) + 2 * grow, height: Math.abs(a.y - b.y) + 2 * grow });

function problems({ width, height, places, stops, legs }: Plan): string[] {
  const found: string[] = [];
  const all: Box = { x: 0, y: 0, width, height };
  places.forEach((place, index) => {
    if (!inside(place, all)) found.push(`${place.name} leaves the map`);
    if (!inside(place.words, place)) found.push(`the name of ${place.name} leaves its place`);
    for (const other of places.slice(index + 1)) if (meet(place, other)) found.push(`${place.name} covers ${other.name}`);
  });
  stops.forEach((stop, index) => {
    const disc = discAt(stop);
    if (!inside(disc, places[stop.place])) found.push(`stop ${stop.step} leaves its place`);
    for (const other of stops.slice(index + 1)) if (meet(disc, discAt(other))) found.push(`stop ${stop.step} covers stop ${other.step}`);
    for (const place of places) if (meet(disc, place.words)) found.push(`stop ${stop.step} covers ${place.name}`);
  });
  legs.forEach((leg, index) => {
    const ends = new Set(stops.filter(({ step }) => step === leg.from || step === leg.to).map(({ place }) => place));
    for (const piece of pieces(leg.points)) {
      const line = boxOf(piece, 1.5);
      if (ends.size > 1 && piece[0].x !== piece[1].x && piece[0].y !== piece[1].y) found.push(`leg ${index} is not straight`);
      if (!inside(boxOf(piece), all)) found.push(`leg ${index} leaves the map`);
      places.forEach((place, at) => {
        if (meet(line, place.words)) found.push(`leg ${index} crosses the name of ${place.name}`);
        if (!ends.has(at) && meet(line, place)) found.push(`leg ${index} crosses ${place.name}`);
      });
      for (const stop of stops) if (stop.step !== leg.from && stop.step !== leg.to && meet(line, discAt(stop))) found.push(`leg ${index} runs through stop ${stop.step}`);
      for (const other of legs.slice(index + 1)) {
        for (const second of pieces(other.points)) {
          const upright = piece[0].x === piece[1].x;
          if (upright === (second[0].x === second[1].x) && meet(line, boxOf(second, 1.5))) found.push(`legs ${index} and ${legs.indexOf(other)} lie on each other`);
        }
      }
    }
  });
  return found;
}

const clean = (diagram: Diagram, room = PHONE) => {
  const planned = plan(diagram, room);
  expect(problems(planned)).toEqual([]);
  expect(planned.stops).toHaveLength(diagram.steps.length);
  return planned;
};

describe("the plan of a diagram", () => {
  it("runs straight down a column of places", () => {
    const { legs, places, width, wall } = clean(draw(STRAIGHT, [[0, 0], [0, 1], [0, 2], [0, 3]]));
    expect(width).toBe(PHONE);
    expect(legs).toHaveLength(3);
    for (const { points } of legs) expect(new Set(points.map(({ x }) => x)).size).toBe(1);
    expect(places[0].width).toBeGreaterThan(places[1].width);
    expect(wall?.y).toBe(places[1].y + places[1].height / 2);
  });

  it("spreads five places over three columns", () => {
    const { places, width } = clean(draw(FIVE, [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 0, false], [1, 0]], 2));
    expect(width).toBe(PHONE);
    const [street, gate, , garage, path] = places;
    expect(street.y).toBeLessThan(gate.y);
    expect(path.x).toBeLessThan(gate.x);
    expect(garage.x).toBeGreaterThan(gate.x);
    expect(garage.y).toBe(path.y);
  });

  it("puts the steps that share a place side by side, and dashes what was not seen", () => {
    const { stops, legs } = clean(draw(STRAIGHT, [[0, 0], [0, 0, false], [0, 0], [null, 1, false], [0, 1], [0, 2]]));
    expect(new Set(stops.slice(0, 3).map(({ y }) => y)).size).toBe(1);
    expect(stops[0].x).toBeLessThan(stops[1].x);
    expect(stops[1].x).toBeLessThan(stops[2].x);
    expect(stops[3].actor).toBeNull();
    expect(legs.map(({ from, to, seen }) => [from, to, seen])).toEqual([[0, 1, false], [1, 2, false], [2, 4, true], [4, 5, true]]);
  });

  it("keeps two actors apart on the same way", () => {
    clean(draw(STRAIGHT, [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2], [0, 3], [1, 3]], 2));
    clean(draw(FIVE, [[0, 0], [1, 4], [0, 1], [1, 2], [0, 2], [1, 1], [0, 3], [1, 0]], 2));
  });

  it("goes back to the same place, again and again", () => {
    clean(draw(STRAIGHT, [[0, 0], [0, 3], [0, 0], [0, 3], [0, 0], [0, 3], [0, 0], [0, 3]]));
    clean(draw(FIVE, [[0, 3], [0, 4], [0, 3], [0, 4], [0, 1], [0, 1], [0, 0], [0, 3]]));
    const { stops } = clean(draw(STRAIGHT, [[0, 3], [0, 1], [0, 1], [0, 0]]));
    expect(stops[1].x).toBeLessThan(stops[2].x);
  });

  it("draws one place on its own, visited or not", () => {
    const { places, wall, legs } = clean(draw([["Porch", "building", 3, 4]], [[0, 0], [0, 0], [null, 0]]));
    expect(places).toHaveLength(1);
    expect(legs).toHaveLength(1);
    expect(wall).toBeNull();
    clean(draw([["Street", "outside", 1, 1], ["Porch", "building", 1, 2]], [[0, 0]]));
    expect(clean(draw([["Porch", "building", 1, 1]], [])).stops).toEqual([]);
  });

  it("keeps the path in the middle, and side places at their side", () => {
    const { places, stops, width } = clean(draw([["Street", "outside", 2, 1], ["Front gate", "gate", 2, 2], ["Driveway", "open", 2, 3], ["Side path", "open", 3, 4]], [[0, 0], [0, 0, false], [0, 0], [null, 1, false], [0, 1], [0, 2], [0, 3]]));
    const middle = ({ x, width: own }: Box) => x + own / 2;
    for (const place of places.slice(0, 3)) expect(middle(place)).toBeCloseTo(width / 2);
    expect(middle(places[3])).toBeGreaterThan(width / 2);
    for (const { x } of stops.slice(0, 6)) expect(Math.abs(x - width / 2)).toBeLessThanOrEqual(60);
    expect(stops[2].x).toBe(stops[4].x);
  });

  it("packs many steps where there is little room, and grows taller", () => {
    const many = draw([["Porch", "building", 1, 3]], Array.from({ length: 8 }, (): StepLine => [0, 0]));
    const { stops, width } = clean(many, 280);
    expect(width).toBe(280);
    expect(new Set(stops.map(({ y }) => y)).size).toBe(2);
    expect(new Set(clean(many, 600).stops.map(({ y }) => y)).size).toBe(1);
    const steps: StepLine[] = [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]];
    const [small, usual] = [clean(draw(FIVE, steps), 180), clean(draw(FIVE, steps))];
    expect(small.width).toBe(180);
    expect(small.height).toBeGreaterThan(usual.height);
    expect(small.places[3].y).not.toBe(small.places[4].y);
  });

  it("keeps long names inside their places", () => {
    const long: PlaceLine[] = FIVE.map(([, ...rest], index) => [["Pavement outside number twenty-two", "Llanfairpwllgwyngyllgogerychwyrndrobwll", "The long gravel driveway beside the hedge", "Double garage", "Path"][index], ...rest]);
    const { places } = clean(draw(long, [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 0]]));
    for (const { lines } of places) expect(lines.length).toBeLessThanOrEqual(4);
  });

  it("moves a place whose spot is taken, and leaves out a step without a place", () => {
    clean(draw([["Lawn", "open", 2, 2], ["Shed", "building", 2, 2], ["Pond", "open", 2, 2], ["Path", "open", 2, 2]], [[0, 0], [0, 1], [0, 2], [0, 3]]));
    const planned = plan(draw(STRAIGHT, [[0, 0], [0, 9], [5, 1]]), PHONE);
    expect(planned.stops.map(({ step, actor }) => [step, actor])).toEqual([[0, 0], [2, null]]);
  });

  it("puts the wall between the outside and a property without a gate", () => {
    const { wall, places } = clean(draw([["Street", "outside", 1, 1], ["Pavement", "outside", 2, 1], ["Garden", "open", 1, 2], ["Porch", "building", 2, 3]], [[0, 0], [0, 1], [0, 2], [0, 3]]));
    expect(wall!.y).toBeGreaterThan(places[0].y + places[0].height);
    expect(wall!.y).toBeLessThan(places[2].y);
  });

  it("never lets anything overlap, whatever is asked", () => {
    let seed = 7;
    const pick = (most: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % most;
    };
    const kinds: Kind[] = ["outside", "gate", "open", "building"];
    const names = ["Street", "Front gate", "Side path by the shed", "Conservatory", "Garage", "Back garden", "Porch"];
    for (let round = 0; round < 1500; round += 1) {
      const spots = new Set<string>();
      const count = 1 + pick(7);
      while (spots.size < count) spots.add(`${1 + pick(3)} ${1 + pick(5)}`);
      const places = [...spots].map((spot): PlaceLine => {
        const [column, row] = spot.split(" ").map(Number);
        return [names[pick(names.length)], row === 1 ? "outside" : kinds[pick(4)], column, row];
      });
      const actors = 1 + pick(3);
      const steps = Array.from({ length: 1 + pick(8) }, (): StepLine => [pick(6) === 0 ? null : pick(actors), pick(count), pick(4) > 0]);
      const diagram = draw(places, steps, actors);
      const room = [300, PHONE, 520, 640][pick(4)];
      const wrong = problems(plan(diagram, room));
      if (wrong.length > 0) throw new Error(`${wrong.join("; ")}\n${JSON.stringify({ places, steps, actors, room })}`);
    }
  });
});

describe("a name on the map", () => {
  it("breaks between words, and inside one that is too long", () => {
    expect(wrap("Side path by the shed", 90)).toEqual(["Side path", "by the shed"]);
    expect(wrap("Conservatory", 60)).toEqual(["Conser-", "vatory"]);
  });

  it("keeps the part that tells it from another", () => {
    const others = new Set(["Back yard right", "Back yard right 2"]);
    expect(wrap("Back yard right 2", 44, others)).toEqual(["Back", "yard", "right", "2"]);
    const long = "Side path behind the garden shed";
    const [left, right] = [`${long} left`, `${long} right`].map((name, _, all) => wrap(name, 60, new Set(all)));
    expect(left.length).toBeLessThanOrEqual(4);
    expect(left.join(" ")).toContain("…");
    expect(left).not.toEqual(right);
  });
});

describe("the step for what is shown", () => {
  const step = (at: number, ...cites: DiagramStep["cites"]): DiagramStep => ({ at, actor: 0, place: 0, text: "", seen: true, cites });
  const steps = [step(10, { picture: "a" }), step(20, { picture: "a" }, { event: 1 }), step(30, { picture: "b" })];
  const incident = { pictures: [{ token: "a", camera: "gate", at: 12 }], events: [{}, {}] };

  it("is the one that cites the picture, or the last one begun", () => {
    expect(stepAt(steps, 12, "a")).toBe(0);
    expect(stepAt(steps, 19, "a")).toBe(1);
    expect(stepAt(steps, 31, null)).toBe(2);
    expect(stepAt(steps, 25, "z")).toBe(1);
    expect(stepAt(steps, 2, null)).toBeNull();
  });

  it("leads to its picture, else its event, else its moment", () => {
    expect(targetOf(steps[0], incident)).toEqual({ picture: "a" });
    expect(targetOf(step(20, { picture: "gone" }, { event: 1 }), incident)).toEqual({ event: 1 });
    expect(targetOf(steps[2], incident)).toEqual({ at: 30 });
    expect(targetOf(step(40, { event: 5 }), incident)).toEqual({ at: 40 });
  });
});

describe("the picture of a step", () => {
  const step = (at: number, ...cites: DiagramStep["cites"]): DiagramStep => ({ ...drawn.diagram!.steps[0], at: started + at, cites });

  it("is the one it cites, or else one its event took while it lasted", () => {
    expect(pictureOf(step(0, { picture: tokens[1] }), gate)?.token).toBe(tokens[1]);
    expect(pictureOf(step(100, { event: 1 }), gate)?.token).toBe(tokens[2]);
    expect(pictureOf(step(50, { event: 2 }), gate)?.token).toBe(tokens[1]);
    expect(pictureOf(step(10), gate)).toBeUndefined();
  });

  it("is none when that camera took one only at another time", () => {
    const events = [{ at: started + 200, until: null, camera: "front_gate", what: "Person" }];
    expect(pictureOf(step(200, { event: 0 }), { ...gate, events })).toBeUndefined();
    expect(pictureOf(step(200, { event: 0 }), { ...gate, ended: null, events })).toBeUndefined();
  });
});
