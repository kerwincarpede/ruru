import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentDetail, IncidentPicture } from "../../app/api";
import { footage, incidentDetail, incidentItem } from "../../test/incidents";
import { camerasOf, createPlace, momentsOf, PLAY_MS, spanOf } from "./place";

const picture = (token: string, camera: string, at: number): IncidentPicture => ({ token, camera, at });

const pictures = [picture("a", "gate", 1000), picture("b", "drive", 1000), picture("c", "gate", 1010), picture("d", "drive", 1020), picture("e", "gate", 1030)];
const gate = incidentDetail({ id: "3-a", picture: "c", pictures, cameras: ["gate", "drive"], started: 1000, ended: 1040 });
const cat = incidentDetail({ id: "2-a", started: 900, ended: 950, picture: "y", pictures: [picture("x", "bins", 900), picture("y", "bins", 910), picture("z", "bins", 920)] });
const dog = incidentDetail({ id: "1-a", started: 800, ended: 850, threat: "high", startedBy: { kind: "alarm", camera: null, mode: null, sensors: [] } });
const all = [gate, cat, dog];
const seen = [1000, 1010, 1020].map((at, index) => ({ at, until: at + 5, camera: index === 1 ? "drive" : "gate", what: "Person" }));

function place(id: string | null = "3-a", known = all) {
  const moved = vi.fn();
  const details = new Map(known.filter((one) => one.id === id).map((one) => [one.id, one]));
  const store = createPlace({ moved, detailOf: (wanted) => details.get(wanted) ?? null });
  const read = (detail: IncidentDetail) => {
    details.set(detail.id, detail);
    store.refresh();
  };
  store.see(all);
  if (id) store.arrive({ id, at: null, camera: null });
  return { store, moved, read };
}

describe("the moments of an incident", () => {
  it("hold every camera's picture of that time, the best one first in line", () => {
    const moments = momentsOf(gate, gate);
    expect(moments.map(({ at, shots }) => [at, shots.length])).toEqual([[1000, 2], [1010, 1], [1020, 1], [1030, 1]]);
    expect(moments[0].best.token).toBe("a");
  });

  it("show the picture a report cites, or the camera that saw something, when the cover is elsewhere", () => {
    const events = [{ at: 1001, until: null, camera: "drive", what: "Car" }];
    expect(momentsOf(gate, { ...gate, events })[0].best.token).toBe("b");
    const summary = [{ text: "It turns in.", cites: [{ picture: "a" }, { event: 0 }] }];
    const report = { finished: true, threat: null, confidence: null, summary, observations: [], conclusions: [], uncertainties: [], diagram: null, why: "", model: "", reviewer: "", corrected: "" };
    expect(momentsOf(gate, { ...gate, events, report })[0].best.token).toBe("a");
  });

  it("are known from the list before the pictures are", () => {
    const moments = momentsOf(incidentItem({ moments: [{ camera: "gate", at: 5 }, { camera: "drive", at: 3 }] }), null);
    expect(moments.map(({ at, best }) => [at, best.token])).toEqual([[3, null], [5, null]]);
  });

  it("have every camera, and span everything that happened", () => {
    const events = [{ at: 990, until: 1100, camera: "bins", what: "Cat" }, { at: 1000, until: null, camera: "", what: "Alarm" }];
    expect(camerasOf(gate, { ...gate, events })).toEqual(["gate", "drive", "bins"]);
    expect(spanOf(gate, { ...gate, events }, 5000)).toEqual({ from: 990, to: 1100 });
    expect(spanOf({ ...gate, ended: null }, null, 5000)).toEqual({ from: 1000, to: 5000 });
    expect(spanOf(incidentItem({ started: 7, ended: 7 }), null, 9)).toEqual({ from: 7, to: 8 });
  });
});

describe("the footage of an incident", () => {
  const film = footage([["gate", 995, 1015], ["drive", 1000, 1025]]);
  const filmed = { ...gate, footage: film };
  const open = () => {
    const made = place(null);
    made.read(filmed);
    made.store.choose("3-a");
    return made;
  };

  it("comes before the pictures, from its start", () => {
    const { store } = open();
    expect(store.now()).toMatchObject({ footage: { start: null, now: null }, playing: false });
    expect(place().store.now().footage).toBeNull();
  });

  it("gives way to any picture that is chosen, and comes back when asked", () => {
    const ways: ((store: ReturnType<typeof open>["store"]) => void)[] = [
      (store) => store.jump(1020),
      (store) => store.step(1),
      (store) => store.pick(null),
      (store) => store.play(),
      (store) => store.choose("3-a", { at: 1000 }),
      (store) => store.arrive({ id: "3-a", at: 1000, camera: null }),
    ];
    for (const way of ways) {
      const { store } = open();
      way(store);
      expect(store.now().footage).toBeNull();
      store.watch({ at: 1005, camera: "gate" });
      expect(store.now()).toMatchObject({ footage: { start: { at: 1005, camera: "gate" } }, playing: false });
      store.stop();
    }
  });

  it("plays instead of the pictures where playing was asked for", () => {
    const { store } = open();
    store.choose("3-a", { play: true });
    expect(store.now()).toMatchObject({ playing: false, footage: {} });
  });

  it("goes back to the picture of the moment it was at", () => {
    const { store } = open();
    store.tellWatched({ at: 1019, camera: "drive" });
    expect(store.now().footage?.now).toEqual({ at: 1019, camera: "drive" });
    store.showPictures();
    expect(store.now()).toMatchObject({ footage: null, time: 1020, shot: { token: "d" } });
    store.tellWatched({ at: 1, camera: "gate" });
    expect(store.now().footage).toBeNull();
    const again = open().store;
    again.showPictures();
    expect(again.now()).toMatchObject({ footage: null, index: 1 });
  });

  it("goes to a moment it has, and shows the picture of one it has not", () => {
    const { store } = open();
    store.visit(1010, "drive");
    expect(store.now().footage?.start).toEqual({ at: 1010, camera: "drive" });
    store.visit(1030, "gate");
    expect(store.now()).toMatchObject({ footage: null, time: 1030 });
    store.visit(1010, "gate");
    expect(store.now()).toMatchObject({ footage: null, time: 1010 });
  });

  it("goes to the camera that is chosen, or shows its picture when it has none of it", () => {
    const { store, read } = open();
    store.tellWatched({ at: 996, camera: "gate" });
    expect(store.pick("drive")).toBe(true);
    expect(store.now().footage?.start).toEqual({ at: 1000, camera: "drive" });
    read({ ...filmed, footage: footage([["gate", 995, 1015]]) });
    expect(store.pick("drive")).toBe(true);
    expect(store.now()).toMatchObject({ footage: null, shot: { camera: "drive" } });
  });

  it("waits under a clip, and goes on when the clip is closed", () => {
    const { store } = open();
    store.visit(1010, "gate");
    store.showClip(seen[0]);
    expect(store.now().footage).toBeNull();
    store.showClip(null);
    expect(store.now().footage?.start).toEqual({ at: 1010, camera: "gate" });
  });

  it("makes room for pictures while the timeline moves, and goes on where it stops", () => {
    const { store } = open();
    store.scrub("3-a", 1000);
    store.scrub("3-a", 1010);
    expect(store.now().footage).toBeNull();
    store.settle();
    expect(store.now().footage?.start).toEqual({ at: 1010, camera: "gate" });
    store.jump(1020);
    store.scrub("3-a", 1000);
    store.settle();
    expect(store.now().footage, "the pictures were chosen before").toBeNull();
  });

  it("never takes the place of pictures someone is looking at", () => {
    const { store, read } = place();
    expect(store.now().footage).toBeNull();
    read(filmed);
    expect(store.now()).toMatchObject({ footage: null, detail: { footage: { number: 1 } } });
    store.watch();
    expect(store.now().footage).toEqual({ start: null, now: null });
    read({ ...filmed, footage: { ...film, number: 2 } });
    expect(store.now().footage).not.toBeNull();
  });

  it("is shown at once where there was no picture at all", () => {
    const { store, read } = place("1-a");
    read({ ...dog, footage: film });
    expect(store.now().footage).not.toBeNull();
  });

  it("goes back to what happens now in one that goes on", () => {
    const { store, read } = open();
    const going = { ...filmed, ended: null };
    store.see([going, cat, dog]);
    read(going);
    store.showPictures();
    expect(store.now()).toMatchObject({ footage: null, following: true });
  });
});

describe("where the viewer is", () => {
  it("starts at the cover of an incident", () => {
    const { store } = place();
    expect(store.now()).toMatchObject({ index: 1, time: 1010, shot: { token: "c" }, older: { id: "2-a" }, newer: null, following: false });
  });

  it("shows the cover until the pictures are known", () => {
    const { store, read } = place();
    store.choose("2-a");
    expect(store.now()).toMatchObject({ item: { id: "2-a" }, detail: null, poster: "y", shot: { token: null } });
    read(cat);
    expect(store.now()).toMatchObject({ index: 1, poster: "y", shot: { token: "y" } });
  });

  it("knows an incident that is not in the list, as from a link", () => {
    const { store, read } = place(null);
    store.arrive({ id: "9-a", at: null, camera: null });
    expect(store.now().item).toBeNull();
    read(incidentDetail({ id: "9-a" }));
    expect(store.now()).toMatchObject({ item: { id: "9-a" }, moments: [], moment: null, time: 1000 });
  });

  it("steps through its pictures and stops at the ends", () => {
    const { store, moved } = place();
    store.step(1);
    expect(store.now()).toMatchObject({ index: 2, time: 1020 });
    store.step(1);
    store.step(1);
    expect(store.now().index).toBe(3);
    expect(moved).toHaveBeenCalledTimes(2);
    expect(moved).toHaveBeenLastCalledWith({ id: "3-a", at: 1030, camera: null });
  });

  it("walks on into the next incident, and back into the last picture of the one before", () => {
    const { store } = place();
    store.walk(-1);
    store.walk(-1);
    expect(store.now()).toMatchObject({ item: { id: "2-a" }, time: 920 });
    store.walk(1);
    expect(store.now()).toMatchObject({ item: { id: "3-a" }, time: 1000 });
    store.skip("older");
    store.skip("older");
    expect(store.now().item?.id).toBe("1-a");
    store.walk(-1);
    expect(store.now().item?.id).toBe("1-a");
  });

  it("never shows a picture from after the time under the finger", () => {
    const { store } = place();
    store.scrub("3-a", 1019);
    expect(store.now()).toMatchObject({ index: 1, time: 1019 });
    store.scrub("3-a", 1);
    expect(store.now().index).toBe(0);
    store.jump(1019);
    expect(store.now()).toMatchObject({ index: 2, time: 1020 });
  });

  it("keeps the chosen camera, going to its nearest picture", () => {
    const { store } = place();
    expect(store.pick("drive")).toBe(true);
    expect(store.now()).toMatchObject({ camera: "drive", time: 1000, shot: { token: "b" } });
    store.step(1);
    expect(store.now().shot?.token).toBe("c");
    expect(store.pick("pool")).toBe(false);
    store.jump(1021, "gate");
    expect(store.now()).toMatchObject({ camera: "gate", time: 1030 });
    expect(store.pick(null)).toBe(true);
    expect(store.now().camera).toBeNull();
    store.choose("2-a", { camera: "bins" });
    store.skip("newer");
    expect(store.now().camera).toBeNull();
  });
});

describe("playing", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("goes through the pictures and stops at the last, then starts again", () => {
    const { store } = place();
    store.play();
    expect(store.now()).toMatchObject({ playing: true, index: 1 });
    vi.advanceTimersByTime(PLAY_MS);
    expect(store.now()).toMatchObject({ playing: true, index: 2 });
    vi.advanceTimersByTime(PLAY_MS);
    expect(store.now()).toMatchObject({ playing: false, index: 3 });
    vi.advanceTimersByTime(PLAY_MS * 3);
    expect(store.now().index).toBe(3);
    store.play();
    expect(store.now()).toMatchObject({ playing: true, index: 0 });
    store.stop();
  });

  it("stops when the viewer takes over", () => {
    const { store } = place();
    store.play();
    store.step(-1);
    vi.advanceTimersByTime(PLAY_MS * 3);
    expect(store.now()).toMatchObject({ playing: false, index: 0 });
    store.play();
    store.pause();
    vi.advanceTimersByTime(PLAY_MS * 3);
    expect(store.now().index).toBe(0);
    store.choose("1-a", { play: true });
    expect(store.now().playing).toBe(false);
  });

  it("has nothing to say when it is paused while nothing plays", () => {
    const { store } = place();
    const told = vi.fn();
    store.subscribe(told);
    store.pause();
    expect(told).not.toHaveBeenCalled();
    store.play();
    told.mockClear();
    store.pause();
    expect(told).toHaveBeenCalledOnce();
  });

  it("shows a clip until the viewer moves", () => {
    const { store } = place("3-a", [{ ...gate, events: seen }]);
    store.play();
    store.showClip(seen[2]);
    expect(store.now()).toMatchObject({ clip: 2, playing: false });
    store.step(1);
    expect(store.now().clip).toBeNull();
    store.choose("2-a", { clip: seen[0], at: 910 });
    expect(store.now()).toMatchObject({ played: seen[0], time: 910 });
  });

  it("goes through the clips until one is closed or the viewer moves", () => {
    const { store } = place("3-a", [{ ...gate, events: seen }]);
    store.showClip(seen[0], true);
    store.showClip(seen[1]);
    expect(store.now()).toMatchObject({ clip: 1, through: true });
    store.showClip(null);
    store.showClip(seen[0]);
    expect(store.now().through).toBe(false);
    store.goThrough(true);
    store.choose("2-a", { clip: seen[0] });
    expect(store.now()).toMatchObject({ played: seen[0], through: false });
  });

  it("shows all the clips on one wall until a clip is chosen or the viewer moves", () => {
    const { store } = place("3-a", [{ ...gate, events: seen }]);
    store.tellWall([seen[1]]);
    expect(store.now().wall).toBeNull();
    store.showClip(seen[1]);
    store.showWall(seen[0]);
    store.tellWall([seen[0], seen[1]]);
    expect(store.now()).toMatchObject({ clip: null, wall: { start: { clip: seen[0] }, on: [0, 1] } });
    store.showClip(seen[1]);
    expect(store.now()).toMatchObject({ clip: 1, wall: null });
    store.showWall(seen[0]);
    store.step(1);
    expect(store.now().wall).toBeNull();
  });
});

describe("an incident going on", () => {
  const going = incidentDetail({ ...gate, ended: null });
  const more = { ...going, pictures: [...pictures, picture("f", "gate", 1040)] };

  function start() {
    const { store, read } = place(null);
    store.see([going, cat]);
    store.arrive({ id: "3-a", at: null, camera: null });
    read(going);
    return { store, read };
  }

  it("follows the newest picture until the viewer moves, and again when asked", () => {
    const { store, read } = start();
    expect(store.now()).toMatchObject({ following: true, index: 3 });
    read(more);
    expect(store.now()).toMatchObject({ following: true, index: 4 });
    store.step(-1);
    read({ ...more, pictures: [...more.pictures, picture("g", "gate", 1050)] });
    expect(store.now()).toMatchObject({ following: false, index: 3 });
    store.follow();
    expect(store.now()).toMatchObject({ following: true, index: 5 });
  });

  it("stays on the picture shown when it ends", () => {
    const { store } = start();
    store.see([{ ...going, ended: 1040 }, cat]);
    expect(store.now()).toMatchObject({ live: false, following: false, index: 3 });
  });
});

describe("which incidents are listed", () => {
  it("opens the first matching incident on its video when filtering changes incidents", () => {
    const { store, read } = place("2-a");
    read({ ...dog, footage: footage([["gate", 800, 820]]) });
    store.filterBy("alarm");
    expect(store.now()).toMatchObject({ item: { id: dog.id }, footage: { start: null } });
    store.showPictures();
    store.filterBy("all");
    expect(store.now().footage).toBeNull();
  });

  it("are only the chosen kind, and the viewer goes to the first of them", () => {
    const { store } = place("2-a");
    expect(store.filterBy("alarm")).toBe(true);
    expect(store.now()).toMatchObject({ kind: "alarm", item: { id: "1-a" }, incidents: [{ id: "1-a" }] });
    expect(store.filterBy("check")).toBe(true);
    store.see(all.map((one) => (one.id === "1-a" ? { ...one, response: "dismissed" as const } : one)));
    expect(store.now().incidents).toHaveLength(1);
    expect(store.filterBy("check")).toBe(false);
    expect(store.filterBy("all")).toBe(true);
    expect(store.now()).toMatchObject({ kind: "all", item: { id: "1-a" } });
  });

  it("gain a new one that fits, and are all shown to reach one that does not", () => {
    const { store } = place("1-a");
    store.filterBy("alarm");
    store.see([{ ...dog, id: "4-a" }, ...all]);
    expect(store.now().incidents.map(({ id }) => id)).toEqual(["4-a", "1-a"]);
    store.arrive({ id: "2-a", at: 910, camera: "bins" });
    expect(store.now()).toMatchObject({ kind: "all", item: { id: "2-a" }, time: 910, camera: "bins" });
  });

  it("gain one that is shown already when its alarm goes off later, and keep one that no longer fits", () => {
    const { store } = place("1-a");
    store.filterBy("alarm");
    store.see([gate, { ...cat, alarms: [{ at: 940, mode: null, sensors: [] }] }, dog]);
    expect(store.now().incidents.map(({ id }) => id)).toEqual(["2-a", "1-a"]);
    store.see([gate, cat, dog]);
    expect(store.now().incidents.map(({ id }) => id)).toEqual(["2-a", "1-a"]);
    expect(store.now().item?.id).toBe("1-a");
  });

  it("tell of every change once, and of none when nothing moved", () => {
    const { store } = place();
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.arrive({ id: "3-a", at: null, camera: null });
    expect(heard).not.toHaveBeenCalled();
    store.showPanel(true);
    expect(store.now().panel).toBe(true);
    stop();
    store.showPanel(false);
    expect(heard).toHaveBeenCalledOnce();
  });
});
