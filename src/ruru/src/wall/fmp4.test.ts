import { describe, expect, it } from "vitest";
import { SPS_MAIN, SPS_RESTRICTED, SPS_SUB, fragment, initSegment, mp4Box } from "../test/fmp4";
import { MAX_DPB_FRAMES, fragmentStart, holdFrames, parseInit } from "./fmp4";

/** Writes an SPS field by field, adding emulation prevention bytes as an encoder does. */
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

/** An SPS with every optional part this reader has to step over. */
function fullSps({ profile = 100, level = 40, widthMbs = 120, heightUnits = 34, frameMbsOnly = 0, refs = 3, restriction = 6 as number | null, constraints = 0 } = {}) {
  const sps = new SpsWriter().u(8, profile).u(8, constraints).u(8, level).ue(0);
  if (profile === 100 || profile === 244) {
    sps.ue(3).u(1, 0).ue(0).ue(0).u(1, 0).u(1, 1);
    // Twelve scaling lists: the first sends deltas until one ends the list; the rest are absent.
    sps.u(1, 1).se(4).se(-12);
    for (let i = 1; i < 12; i++) sps.u(1, 0);
  }
  sps.ue(0).ue(1).u(1, 0).se(1).se(-1).ue(2).se(3).se(-3);
  sps.ue(refs).u(1, 0).ue(widthMbs - 1).ue(heightUnits - 1).u(1, frameMbsOnly);
  if (!frameMbsOnly) sps.u(1, 0);
  sps.u(1, 1).u(1, 1).ue(0).ue(0).ue(0).ue(4);
  // VUI: extended aspect ratio, overscan, colour, chroma location, timing, NAL and VCL HRD.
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
    // Never fewer than the reference frames, never more than H.264 allows.
    expect(holdFrames(fullSps({ restriction: 0, refs: 3 }))).toBe(3);
    expect(holdFrames(fullSps({ restriction: 40, refs: 3 }))).toBe(MAX_DPB_FRAMES);
  });

  it("reads past scaling lists, picture order type 1, fields, cropping and HRD parameters", () => {
    // Level 4.0, 1920×1088 in fields: 32768 / 8160 = 4 frames.
    expect(holdFrames(fullSps({ restriction: null }))).toBe(4);
    // Level 1b on Main, 176×144: 396 / 99 = 4 frames.
    expect(holdFrames(fullSps({ profile: 77, level: 11, constraints: 0x10, widthMbs: 11, heightUnits: 9, frameMbsOnly: 1, refs: 1, restriction: null }))).toBe(4);
    // An unknown level counts as the largest.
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
    // A box that claims more bytes than there are.
    expect(parseInit(new Uint8Array([0, 0, 1, 0, ...mp4Box("moov").slice(4)]).buffer)).toBeUndefined();
    // A truncated mdhd.
    const short = new Uint8Array(mp4Box("moov", mp4Box("trak", mp4Box("mdia", mp4Box("mdhd", [1, 0, 0, 0])))));
    expect(parseInit(short.buffer)).toBeUndefined();
  });
});

describe("fragmentStart", () => {
  it("reads when each fragment starts, in seconds", () => {
    expect(fragmentStart(fragment(180000), 90000)).toBe(2);
    expect(fragmentStart(fragment(2 ** 33, 1), 2 ** 30)).toBe(8);
  });

  it("returns nothing for anything that is not a fragment", () => {
    expect(fragmentStart(initSegment(90000), 90000)).toBeUndefined();
    expect(fragmentStart(new ArrayBuffer(3), 90000)).toBeUndefined();
    const short = new Uint8Array(mp4Box("moof", mp4Box("traf", mp4Box("tfdt", [1, 0, 0, 0]))));
    expect(fragmentStart(short.buffer, 90000)).toBeUndefined();
  });
});
