export interface TrackInfo {
  timescale: number;
  holdFrames?: number;
}

export const MAX_DPB_FRAMES = 16;

const MAX_DPB_MBS: Record<number, number> = {
  9: 396, 10: 396, 11: 900, 12: 2376, 13: 2376, 20: 2376, 21: 4752, 22: 8100, 30: 8100, 31: 18000,
  32: 20480, 40: 32768, 41: 32768, 42: 34816, 50: 110400, 51: 184320, 52: 184320, 60: 696320, 61: 696320, 62: 696320,
};
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);

function box(view: DataView, type: string, start = 0, end = view.byteLength): [number, number] | undefined {
  let at = start;
  while (at + 8 <= end) {
    const size = view.getUint32(at);
    if (size < 8 || at + size > end) return;
    if (fourcc(view, at + 4) === type) return [at + 8, at + size];
    at += size;
  }
}

function path(view: DataView, types: string[]): [number, number] | undefined {
  let range: [number, number] | undefined = [0, view.byteLength];
  for (const type of types) {
    range = box(view, type, range[0], range[1]);
    if (!range) return;
  }
  return range;
}

const fourcc = (view: DataView, at: number) =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

export function parseInit(chunk: ArrayBuffer): TrackInfo | undefined {
  const view = new DataView(chunk);
  try {
    const mdhd = path(view, ["moov", "trak", "mdia", "mdhd"]);
    if (!mdhd) return;
    const timescale = view.getUint32(mdhd[0] + (view.getUint8(mdhd[0]) === 1 ? 20 : 12));
    if (!timescale) return;
    const sps = avcSps(view);
    return { timescale, holdFrames: sps && holdFrames(sps) };
  } catch {
    return;
  }
}

function avcSps(view: DataView): Uint8Array | undefined {
  const stsd = path(view, ["moov", "trak", "mdia", "minf", "stbl", "stsd"]);
  if (!stsd) return;
  const entry = stsd[0] + 8;
  if (entry + 8 > stsd[1] || !fourcc(view, entry + 4).startsWith("avc")) return;
  const avcC = box(view, "avcC", entry + 8 + 78, Math.min(entry + view.getUint32(entry), stsd[1]));
  if (!avcC || !(view.getUint8(avcC[0] + 5) & 0x1f)) return;
  return new Uint8Array(view.buffer, view.byteOffset + avcC[0] + 8, view.getUint16(avcC[0] + 6));
}

export interface Fragment {
  start: number;
  key?: boolean;
  timescale: number;
  timeAt: number;
  wide: boolean;
}

const NOT_SYNC = 0x10000;

export function parseFragment(chunk: ArrayBuffer, timescale: number): Fragment | undefined {
  const view = new DataView(chunk);
  try {
    const traf = path(view, ["moof", "traf"]);
    const tfdt = traf && box(view, "tfdt", ...traf);
    if (!tfdt) return;
    const wide = view.getUint8(tfdt[0]) === 1;
    const timeAt = tfdt[0] + 4;
    const time = wide ? Number(view.getBigUint64(timeAt)) : view.getUint32(timeAt);
    const flags = sampleFlags(view, traf);
    return { start: time / timescale, key: flags === undefined ? undefined : !(flags & NOT_SYNC), timescale, timeAt, wide };
  } catch {
    return;
  }
}

export function moveFragment(chunk: ArrayBuffer, { start, timescale, timeAt, wide }: Fragment, to: number): number {
  const time = Math.max(0, Math.round(to * timescale));
  if (time === Math.round(start * timescale)) return start;
  const view = new DataView(chunk);
  if (wide) view.setBigUint64(timeAt, BigInt(time));
  else view.setUint32(timeAt, time);
  return time / timescale;
}

function sampleFlags(view: DataView, traf: [number, number]): number | undefined {
  const trun = box(view, "trun", ...traf);
  if (trun) {
    const has = view.getUint32(trun[0]) & 0xffffff;
    const first = trun[0] + 8 + (has & 0x1 ? 4 : 0);
    if (has & 0x4) return view.getUint32(first);
    if (has & 0x400) return view.getUint32(first + (has & 0x100 ? 4 : 0) + (has & 0x200 ? 4 : 0));
  }
  const tfhd = box(view, "tfhd", ...traf);
  if (!tfhd) return;
  const has = view.getUint32(tfhd[0]) & 0xffffff;
  if (!(has & 0x20)) return;
  return view.getUint32(tfhd[0] + 8 + (has & 0x1 ? 8 : 0) + (has & 0x2 ? 4 : 0) + (has & 0x8 ? 4 : 0) + (has & 0x10 ? 4 : 0));
}

export function join(chunks: ArrayBuffer[]): ArrayBuffer {
  if (chunks.length === 1) return chunks[0];
  const joined = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let at = 0;
  for (const chunk of chunks) {
    joined.set(new Uint8Array(chunk), at);
    at += chunk.byteLength;
  }
  return joined.buffer;
}

class Bits {
  private readonly bytes: number[] = [];
  private at = 0;

  constructor(nal: Uint8Array) {
    let zeros = 0;
    for (const byte of nal) {
      if (zeros >= 2 && byte === 3) {
        zeros = 0;
        continue;
      }
      this.bytes.push(byte);
      zeros = byte === 0 ? zeros + 1 : 0;
    }
  }

  u(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const byte = this.bytes[this.at >> 3];
      if (byte === undefined) throw new RangeError("SPS ended early");
      value = value * 2 + ((byte >> (7 - (this.at & 7))) & 1);
      this.at++;
    }
    return value;
  }

  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) {
      if (++zeros > 31) throw new RangeError("Bad Exp-Golomb code");
    }
    return 2 ** zeros - 1 + this.u(zeros);
  }

  se(): number {
    const code = this.ue();
    return code % 2 ? (code + 1) / 2 : -code / 2;
  }
}

function skipHrd(bits: Bits): void {
  const count = bits.ue() + 1;
  bits.u(8);
  for (let i = 0; i < count; i++) {
    bits.ue();
    bits.ue();
    bits.u(1);
  }
  bits.u(20);
}

export function holdFrames(sps: Uint8Array): number | undefined {
  try {
    const bits = new Bits(sps.subarray(1));
    const profile = bits.u(8);
    const constraints = bits.u(8);
    const level = bits.u(8);
    bits.ue();
    if (HIGH_PROFILES.has(profile)) {
      const chroma = bits.ue();
      if (chroma === 3) bits.u(1);
      bits.ue();
      bits.ue();
      bits.u(1);
      if (bits.u(1)) {
        for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
          if (!bits.u(1)) continue;
          let last = 8;
          let next = 8;
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
            if (next !== 0) next = (last + bits.se() + 256) % 256;
            last = next === 0 ? last : next;
          }
        }
      }
    }
    bits.ue();
    const poc = bits.ue();
    if (poc === 0) bits.ue();
    else if (poc === 1) {
      bits.u(1);
      bits.se();
      bits.se();
      const cycle = bits.ue();
      for (let i = 0; i < cycle; i++) bits.se();
    }
    const refs = bits.ue();
    bits.u(1);
    const width = bits.ue() + 1;
    const mapUnits = bits.ue() + 1;
    const frameMbsOnly = bits.u(1);
    if (!frameMbsOnly) bits.u(1);
    const mbs = width * mapUnits * (2 - frameMbsOnly);
    bits.u(1);
    if (bits.u(1)) {
      bits.ue();
      bits.ue();
      bits.ue();
      bits.ue();
    }
    const levelIdc = level === 11 && constraints & 0x10 && (profile === 66 || profile === 77 || profile === 88) ? 9 : level;
    let dpb = Math.min(Math.floor((MAX_DPB_MBS[levelIdc] ?? MAX_DPB_MBS[62]) / mbs), MAX_DPB_FRAMES);
    if (bits.u(1)) {
      if (bits.u(1) && bits.u(8) === 255) bits.u(32);
      if (bits.u(1)) bits.u(1);
      if (bits.u(1)) {
        bits.u(4);
        if (bits.u(1)) bits.u(24);
      }
      if (bits.u(1)) {
        bits.ue();
        bits.ue();
      }
      if (bits.u(1)) bits.u(65);
      const nalHrd = bits.u(1);
      if (nalHrd) skipHrd(bits);
      const vclHrd = bits.u(1);
      if (vclHrd) skipHrd(bits);
      if (nalHrd || vclHrd) bits.u(1);
      bits.u(1);
      if (bits.u(1)) {
        bits.u(1);
        bits.ue();
        bits.ue();
        bits.ue();
        bits.ue();
        bits.ue();
        dpb = Math.max(1, bits.ue());
      }
    }
    return Math.min(Math.max(dpb, refs), MAX_DPB_FRAMES);
  } catch {
    return;
  }
}
