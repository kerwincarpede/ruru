/** Builds the fMP4 pieces go2rtc sends, for tests. Only the boxes the player reads are filled in. */

const text = (value: string) => [...value].map((c) => c.charCodeAt(0));
const u16 = (value: number) => [value >> 8, value & 0xff];
const u32 = (value: number) => [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];

/** An MP4 box of `type` around `body`. */
export function mp4Box(type: string, ...body: number[][]): number[] {
  const content = body.flat();
  return [...u32(content.length + 8), ...text(type), ...content];
}

const hex = (value: string) => value.match(/../g)!.map((pair) => parseInt(pair, 16));

/** An SPS from x264: Main profile, level 3.0, 640×360, no bitstream restriction, so 8 frames held back. */
export const SPS_SUB = hex("674d401eda0280bfe5c0440000030004000003007810");
/** High profile, level 4.1, 1920×1080, two reference frames: 4 frames held back. */
export const SPS_MAIN = hex("67640029acb603c0113f2e022000000300200000070080");
/** As SPS_SUB, with x264's bitstream restriction of one frame. */
export const SPS_RESTRICTED = hex("674d401eda0280bfe5c044000003000400000300783c58ba80");

/** go2rtc's init segment: ftyp, then a moov whose one track has `timescale` and, for H.264, `sps`. */
export function initSegment(timescale: number, sps: number[] | null = SPS_SUB, codec = "avc1"): ArrayBuffer {
  const mdhd = mp4Box("mdhd", [0, 0, 0, 0], u32(0), u32(0), u32(timescale), u32(0), [0x55, 0xc4, 0, 0]);
  const avcC = sps ? mp4Box("avcC", [1, sps[1], sps[2], sps[3], 0xff, 0xe1], u16(sps.length), sps, [1], u16(0)) : [];
  const entry = mp4Box(codec, new Array(78).fill(0), avcC);
  const stsd = mp4Box("stsd", [0, 0, 0, 0], u32(1), entry);
  const trak = mp4Box("trak", mp4Box("mdia", mdhd, mp4Box("minf", mp4Box("stbl", stsd))));
  return new Uint8Array([...mp4Box("ftyp", text("iso5"), u32(512)), ...mp4Box("moov", trak)]).buffer;
}

/** One go2rtc fragment: a moof whose tfdt says the frame starts at `start` timescale units, and its mdat. */
export function fragment(start: number, version: 0 | 1 = 0): ArrayBuffer {
  const time = version === 1 ? [...u32(Math.floor(start / 2 ** 32)), ...u32(start % 2 ** 32)] : u32(start);
  const traf = mp4Box("traf", mp4Box("tfhd", [0, 0, 0, 0], u32(1)), mp4Box("tfdt", [version, 0, 0, 0], time));
  return new Uint8Array([...mp4Box("moof", mp4Box("mfhd", [0, 0, 0, 0], u32(1)), traf), ...mp4Box("mdat", [0, 0, 0, 1, 0x65])]).buffer;
}
