import { describe, expect, it } from "vitest";
import { incidentDetail } from "../../test/incidents";
import { leadOf, nextGood, paceOf, partsAt, realAt, reelOf, timeAt } from "./reel";

const event = (camera: string, at: number, until: number | null) => ({ camera, at, until, what: "Person" });
const reel = (...events: ReturnType<typeof event>[]) => reelOf(incidentDetail({ id: "a", started: 1000, ended: 1300, events }));
const cameras = (one: ReturnType<typeof reel>, time: number) => partsAt(one, one.pieces, time).map(({ camera }) => camera);

describe("clips on one clock", () => {
  it("run side by side while they overlap, and skip the time without any", () => {
    const one = reel(event("yard", 1010, 1030), event("gate", 1000, 1020), event("", 1100, 1110), event("gate", 1200, 1210));
    expect(one.length).toBe(40 + 20);
    expect(cameras(one, 0)).toEqual(["gate"]);
    expect(cameras(one, 15)).toEqual(["gate", "yard"]);
    expect(cameras(one, 35)).toEqual(["yard"]);
    expect(realAt(one, 39)).toBe(1034);
    expect(realAt(one, 40)).toBe(1195);
    expect(cameras(one, 60)).toEqual(["gate"]);
    expect([timeAt(one, 1034), timeAt(one, 1100), timeAt(one, 1200), timeAt(one, 5000)]).toEqual([39, 40, 45, 60]);
  });

  it("always have one to show, also a moment before the time without any", () => {
    const start = 1_798_099_200;
    const one = reel(event("gate", start, start + 30), event("yard", start + 300, start + 310));
    expect(cameras(one, 40 - 1e-9)).toEqual(["gate"]);
  });

  it("never show the same recording of a camera twice", () => {
    const one = reel(event("gate", 1000, 1050), event("gate", 1010, 1020), event("gate", 1040, 1080));
    expect(one.length).toBe(90);
    expect(one.pieces.map(({ clip, starts, from, to }) => [clip, starts, from, to])).toEqual([
      [0, 995, 995, 1055],
      [2, 1035, 1055, 1085],
    ]);
    expect(partsAt(one, one.spans, 20).map(({ clip }) => clip)).toEqual([0, 1]);
  });

  it("end where Ruru cuts a long one, or with an incident that is over", () => {
    expect(reel(event("gate", 1000, 9000)).length).toBe(300);
    expect(reel(event("gate", 1200, null)).length).toBe(110);
  });

  it("go on to the next one that can be played", () => {
    const one = reel(event("gate", 1000, 1020), event("yard", 1010, 1030), event("gate", 1200, 1210));
    expect(nextGood(one, 3, (clip) => clip === 0)).toBe(10);
    expect(nextGood(one, 3, (clip) => clip < 2)).toBe(40);
    expect(nextGood(one, 3, () => true)).toBe(one.length);
  });
});

describe("the pace of one video", () => {
  const seen = { want: 10, now: 10, length: 30, ready: true, seeking: false, speed: 1 };

  it("keeps to the clock, and jumps only when it is far off", () => {
    expect(paceOf(seen)).toBe("go");
    expect(paceOf({ ...seen, now: 9.5 })).toBe("catch");
    expect(paceOf({ ...seen, now: 9.5, speed: 4 })).toBe("go");
    expect(paceOf({ ...seen, now: 10.5 })).toBe("rest");
    expect(paceOf({ ...seen, now: 0 })).toBe("seek");
  });

  it("waits for what is not there yet, and rests at its end", () => {
    expect(paceOf({ ...seen, length: NaN })).toBe("wait");
    expect(paceOf({ ...seen, ready: false })).toBe("wait");
    expect(paceOf({ ...seen, now: 0, seeking: true })).toBe("wait");
    expect(paceOf({ ...seen, want: 29.5, now: 30, speed: 4 })).toBe("rest");
    expect(paceOf({ ...seen, want: 31, now: 30, ready: false })).toBe("rest");
  });
});

describe("the large one", () => {
  const lead = (one: ReturnType<typeof reel>, time: number) => leadOf(partsAt(one, one.pieces, time), "starts");

  it("is where something began last, once there are three", () => {
    const one = reel(event("gate", 1000, 1040), event("yard", 1010, 1040), event("street", 1020, 1030));
    expect(lead(one, 15)).toBeNull();
    expect(lead(one, 25)).toBe("street");
    expect(lead(one, 42)).toBeNull();
  });

  it("stays when an earlier clip of another camera goes on in the next", () => {
    const one = reel(event("gate", 1000, 1040), event("street", 1005, 1090), event("gate", 1010, 1090), event("yard", 1030, 1090));
    expect([lead(one, 40), lead(one, 60)]).toEqual(["yard", "yard"]);
  });
});
