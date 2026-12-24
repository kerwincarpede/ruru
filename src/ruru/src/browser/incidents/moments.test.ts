import { describe, expect, it } from "vitest";
import type { IncidentDetail } from "../../app/api";
import { incidentDetail, incidentItem } from "../../test/incidents";
import { ahead, cameraShot, eventAt, iconFor, momentsIn, pictureOf, trackOf, unread } from "./moments";
import type { Place } from "./place";

const picture = (token: string, at: number, camera = "gate") => ({ token, at, camera });
const one = (id: string, tokens: string[], started = 1000) => incidentDetail({ id, started, ended: started + 60, picture: tokens[0], pictures: tokens.map((token, index) => picture(token, started + index * 10)) });
const list = [one("c", ["c0", "c1"], 3000), one("b", ["b0", "b1", "b2"], 2000), one("a", ["a0", "a1"], 1000)];
const known = (ids: string[]) => (id: string) => (ids.includes(id) ? (list.find((detail) => detail.id === id) as IncidentDetail) : null);
const at = (id: string, index: number, camera: string | null = null) => {
  const detail = list.find((incident) => incident.id === id) as IncidentDetail;
  return { incidents: list, item: detail, detail, index, camera, poster: detail.pictures[index].token } as unknown as Place;
};

describe("what an incident is about", () => {
  it.each([
    ["Person waiting at the main gate", "person"],
    ["Cat beside the bins", "dog"],
    ["Car leaves the driveway", "car"],
    ["Bird on the wall", "bird"],
    ["Person walking a dog", "person"],
    ["Rain and glare, no clear person", "activity"],
    ["Nothing clear in the pictures", "activity"],
    ["No person, a cat on the wall", "dog"],
  ])("%s", (title, icon) => expect(iconFor(title)).toBe(icon));
});

describe("moments", () => {
  it("are worked out once for each answer of the server", () => {
    expect(momentsIn(list[0], list[0])).toBe(momentsIn(list[0], list[0]));
    expect(momentsIn(list[0], list[0])).toHaveLength(2);
  });

  it("have the event of their own camera only", () => {
    const events = [
      { at: 1000, until: 1000, camera: "", what: "Request" },
      { at: 1000, until: 1010, camera: "yard", what: "Cat" },
      { at: 1000, until: null, camera: "gate", what: "Person" },
    ];
    expect(eventAt(events, { camera: "gate", at: 5000 })).toBe(2);
    expect(eventAt(events, { camera: "yard", at: 1012 })).toBe(1);
    expect(eventAt(events, { camera: "yard", at: 1020 })).toBeNull();
    expect(eventAt(events, { camera: "", at: 1000 })).toBeNull();
  });

  it("find the picture of a camera nearest in time", () => {
    const moments = momentsIn(list[1], list[1]);
    expect(cameraShot(moments, "gate", 2011)?.token).toBe("b1");
    expect(cameraShot(moments, "yard", 2011)).toBeNull();
  });
});

describe("the picture of a clip", () => {
  const event = { at: 1000, until: 1030, camera: "gate", what: "Person" };
  const pictures = [990, 1000, 1010, 1030].map((at) => ({ token: `gate-${at}`, camera: "gate", at }));

  it("is the incident's own when it was taken then, or else one from the middle", () => {
    expect(pictureOf(incidentDetail({ pictures, picture: "gate-1030" }), event)).toBe("gate-1030");
    expect(pictureOf(incidentDetail({ pictures, picture: "gate-990" }), event)).toBe("gate-1010");
  });

  it("is never from another camera or another time", () => {
    expect(pictureOf(incidentDetail({ pictures: [{ token: "yard", camera: "yard", at: 1010 }, pictures[0]], picture: "yard" }), event)).toBeNull();
  });
});

describe("what to get ready", () => {
  it("is the way the finger goes first, on into the next incident, and a little behind", () => {
    expect(ahead(at("b", 1), 1, 6, known(["a", "b", "c"])).slice(0, 5)).toEqual(["b/b1", "b/b2", "c/c0", "c/c1", "b/b0"]);
    expect(ahead(at("b", 1), -1, 6, known(["a", "b", "c"])).slice(0, 4)).toEqual(["b/b1", "b/b0", "a/a1", "a/a0"]);
  });

  it("is only the picture of the list where the rest is not read yet", () => {
    expect(ahead(at("b", 2), 1, 6, known(["b"]))).toContain("c/c0");
    expect(ahead(at("b", 2), 1, 6, known(["b"]))).not.toContain("c/c1");
    expect(ahead({ item: null } as Place, 1, 6, known([]))).toEqual([]);
  });

  it("reads the next incidents, those already read left out", () => {
    expect(unread(at("b", 0), 1, 4, known([]))).toEqual(["c", "a"]);
    expect(unread(at("b", 0), -1, 4, known(["a"]))).toEqual(["c"]);
    expect(unread({ incidents: list, item: null } as unknown as Place, 1, 4, known([]))).toEqual([]);
  });
});

describe("the track", () => {
  const long = incidentDetail({
    started: 1000,
    ended: 9000,
    pictures: [picture("a", 1000), picture("b", 1060), picture("c", 8950)],
    events: [
      { at: 1000, until: 1070, camera: "gate", what: "Person" },
      { at: 8940, until: 9000, camera: "yard", what: "Person" },
    ],
  });

  it("folds a long quiet time, and stays true to the rest", () => {
    const track = trackOf(long, long, 9000);
    expect(track.stretches.map(({ quiet }) => quiet)).toEqual([false, true, false]);
    expect(track.stretches[1].width).toBeLessThan(0.1);
    expect(track.stretches.reduce((sum, { width }) => sum + width, 0)).toBeCloseTo(1);
    for (const time of [1000, 1060, 8950, 9000]) expect(track.at(track.part(time))).toBeCloseTo(time, 0);
    expect(track.part(0)).toBe(0);
    expect(track.part(1e9)).toBe(1);
  });

  it("goes up to now while it goes on", () => {
    const going = incidentItem({ started: 1000, ended: null, moments: [{ camera: "gate", at: 1010 }] });
    const track = trackOf(going, null, 1500);
    expect(track.at(1)).toBeCloseTo(1500);
    expect(track.part(1010)).toBeGreaterThan(0);
  });

  it("holds without any picture", () => {
    const track = trackOf(incidentItem({ started: 1000, ended: 1000 }), null, 5000);
    expect(track.stretches).toHaveLength(1);
    expect(track.part(1000)).toBeGreaterThanOrEqual(0);
  });
});
