import { describe, expect, it } from "vitest";
import { SPS_MAIN, SPS_RESTRICTED, SPS_SUB, fragment, initSegment, mp4Box } from "../test/fmp4";
import { MAX_DPB_FRAMES, holdFrames, join, moveFragment, parseFragment, parseInit } from "./fmp4";

class SpsWriter {
  private bits: number[] = [];
  u(count: number, value: number) {
    for (let i = count - 1; i >= 0; i--) this.bits.push(Math.floor(value / 2 ** i) % 2);
    return this;
  }
  ue(value: number) {
    const code = value + 1;
    const length = Math.floor(Math.log2(code));
    return this.u(length, 0).u(length + 1, code);
  }
  se(value: number) {
    return this.ue(value > 0 ? 2 * value - 1 : -2 * value);
  }
  nal(): Uint8Array {
    const bits = [...this.bits, 1];
    while (bits.length % 8) bits.push(0);
    const out = [0x67];
    let zeros = 0;
    for (let i = 0; i < bits.length; i += 8) {
      const byte = bits.slice(i, i + 8).reduce((value, bit) => value * 2 + bit, 0);
      if (zeros >= 2 && byte <= 3) {
        out.push(3);
        zeros = 0;
      }
      out.push(byte);
      zeros = byte === 0 ? zeros + 1 : 0;
    }
    return new Uint8Array(out);
  }
}

function fullSps({ profile = 100, level = 40, widthMbs = 120, heightUnits = 34, frameMbsOnly = 0, refs = 3, restriction = 6 as number | null, constraints = 0 } = {}) {
  const sps = new SpsWriter().u(8, profile).u(8, constraints).u(8, level).ue(0);
  if (profile === 100 || profile === 244) {
    sps.ue(3).u(1, 0).ue(0).ue(0).u(1, 0).u(1, 1);
    sps.u(1, 1).se(4).se(-12);
    for (let i = 1; i < 12; i++) sps.u(1, 0);
  }
  sps.ue(0).ue(1).u(1, 0).se(1).se(-1).ue(2).se(3).se(-3);
  sps.ue(refs).u(1, 0).ue(widthMbs - 1).ue(heightUnits - 1).u(1, frameMbsOnly);
  if (!frameMbsOnly) sps.u(1, 0);
  sps.u(1, 1).u(1, 1).ue(0).ue(0).ue(0).ue(4);
  sps.u(1, 1).u(1, 1).u(8, 255).u(16, 1).u(16, 1).u(1, 1).u(1, 0).u(1, 1).u(3, 5).u(1, 0).u(1, 1).u(24, 0x010101);
  sps.u(1, 1).ue(0).ue(0).u(1, 1).u(32, 1).u(32, 50).u(1, 1);
  for (let hrd = 0; hrd < 2; hrd++) sps.u(1, 1).ue(1).u(4, 0).u(4, 0).ue(1).ue(1).u(1, 0).ue(2).ue(2).u(1, 1).u(20, 0);
  sps.u(1, 0).u(1, 0);
  if (restriction === null) return sps.u(1, 0).nal();
  return sps.u(1, 1).u(1, 1).ue(0).ue(0).ue(16).ue(16).ue(0).ue(restriction).nal();
}

describe("holdFrames", () => {
  it("is the decoded picture buffer the level allows at the picture size when the stream does not say", () => {
    expect(holdFrames(new Uint8Array(SPS_SUB))).toBe(8);
    expect(holdFrames(new Uint8Array(SPS_MAIN))).toBe(4);
  });

  it("is the stream's own frame buffering when it gives one", () => {
    expect(holdFrames(new Uint8Array(SPS_RESTRICTED))).toBe(1);
    expect(holdFrames(fullSps({ restriction: 6 }))).toBe(6);
    expect(holdFrames(fullSps({ restriction: 0, refs: 3 }))).toBe(3);
    expect(holdFrames(fullSps({ restriction: 40, refs: 3 }))).toBe(MAX_DPB_FRAMES);
  });

  it("reads past scaling lists, picture order type 1, fields, cropping and HRD parameters", () => {
    expect(holdFrames(fullSps({ restriction: null }))).toBe(4);
    expect(holdFrames(fullSps({ profile: 77, level: 11, constraints: 0x10, widthMbs: 11, heightUnits: 9, frameMbsOnly: 1, refs: 1, restriction: null }))).toBe(4);
    expect(holdFrames(fullSps({ profile: 77, level: 99, widthMbs: 11, heightUnits: 9, frameMbsOnly: 1, refs: 1, restriction: null }))).toBe(MAX_DPB_FRAMES);
  });

  it("gives up on an SPS it cannot read", () => {
    expect(holdFrames(new Uint8Array([0x67, 0x4d]))).toBeUndefined();
    expect(holdFrames(new Uint8Array([0x67, 0x4d, 0x40, 0x1e, 0, 0, 0, 0, 0, 0]))).toBeUndefined();
  });
});

describe("parseInit", () => {
  it("reads the timescale and the decoder's hold-back from go2rtc's init segment", () => {
    expect(parseInit(initSegment(90000))).toEqual({ timescale: 90000, holdFrames: 8 });
    expect(parseInit(initSegment(1000, SPS_MAIN))).toEqual({ timescale: 1000, holdFrames: 4 });
  });

  it("leaves the hold-back unknown for other codecs or an init segment without an SPS", () => {
    expect(parseInit(initSegment(90000, null, "hvc1"))).toEqual({ timescale: 90000, holdFrames: undefined });
    expect(parseInit(initSegment(90000, null))).toEqual({ timescale: 90000, holdFrames: undefined });
  });

  it("returns nothing for anything that is not an init segment", () => {
    expect(parseInit(fragment(0))).toBeUndefined();
    expect(parseInit(new ArrayBuffer(4))).toBeUndefined();
    expect(parseInit(initSegment(0))).toBeUndefined();
    expect(parseInit(new Uint8Array([0, 0, 1, 0, ...mp4Box("moov").slice(4)]).buffer)).toBeUndefined();
    const short = new Uint8Array(mp4Box("moov", mp4Box("trak", mp4Box("mdia", mp4Box("mdhd", [1, 0, 0, 0])))));
    expect(parseInit(short.buffer)).toBeUndefined();
  });
});

describe("parseFragment", () => {
  it("reads when each fragment starts, in seconds", () => {
    expect(parseFragment(fragment(180000), 90000)?.start).toBe(2);
    expect(parseFragment(fragment(2 ** 33, 1), 2 ** 30)?.start).toBe(8);
  });

  it("tells keyframes from the frames that need them", () => {
    expect(parseFragment(fragment(0, 1, true), 90000)?.key).toBe(true);
    expect(parseFragment(fragment(0, 1, false), 90000)?.key).toBe(false);
    expect(parseFragment(fragment(0), 90000)?.key).toBeUndefined();
  });

  it("reads the keyframe flag from the sample list when the muxer writes it there", () => {
    const withTrun = (...trun: number[]) => new Uint8Array(mp4Box("moof", mp4Box("traf", mp4Box("tfhd", [0, 0, 0, 0], [0, 0, 0, 1]), mp4Box("tfdt", [0, 0, 0, 0], [0, 0, 0, 0]), mp4Box("trun", trun)))).buffer;
    expect(parseFragment(withTrun(0, 0, 0, 5, 0, 0, 0, 1, 0, 0, 0, 9, 2, 0, 0, 0), 1)?.key).toBe(true);
    expect(parseFragment(withTrun(0, 0, 0, 4, 0, 0, 0, 1, 1, 1, 0, 0), 1)?.key).toBe(false);
    expect(parseFragment(withTrun(0, 0, 7, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 1, 1, 0, 0), 1)?.key).toBe(false);
  });

  it("returns nothing for anything that is not a fragment", () => {
    expect(parseFragment(initSegment(90000), 90000)).toBeUndefined();
    expect(parseFragment(new ArrayBuffer(3), 90000)).toBeUndefined();
    const short = new Uint8Array(mp4Box("moof", mp4Box("traf", mp4Box("tfdt", [1, 0, 0, 0]))));
    expect(parseFragment(short.buffer, 90000)).toBeUndefined();
  });
});

describe("moveFragment", () => {
  it.each([0, 1] as const)("moves a fragment to a new time and changes nothing else, in version %s times", (version) => {
    const chunk = fragment(180000, version, true);
    const at = moveFragment(chunk, parseFragment(chunk, 90000)!, 2.0301);
    expect(at).toBeCloseTo(2.0301, 6);
    expect(new Uint8Array(chunk)).toEqual(new Uint8Array(fragment(Math.round(2.0301 * 90000), version, true)));
  });

  it("never moves a fragment before the start, and leaves one that is in place as it is", () => {
    const chunk = fragment(900, 1);
    expect(moveFragment(chunk, parseFragment(chunk, 90000)!, 0.010001)).toBe(0.01);
    expect(moveFragment(chunk, parseFragment(chunk, 90000)!, -1)).toBe(0);
    expect(parseFragment(chunk, 90000)?.start).toBe(0);
  });
});

describe("join", () => {
  it("puts fragments end to end, and leaves a lone one as it is", () => {
    const one = new Uint8Array([1, 2]).buffer;
    expect(join([one])).toBe(one);
    expect([...new Uint8Array(join([one, new Uint8Array([3]).buffer]))]).toEqual([1, 2, 3]);
  });
});
