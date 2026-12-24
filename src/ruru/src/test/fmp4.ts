const text = (value: string) => [...value].map((c) => c.charCodeAt(0));
const u16 = (value: number) => [value >> 8, value & 0xff];
const u32 = (value: number) => [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];

export function mp4Box(type: string, ...body: number[][]): number[] {
  const content = body.flat();
  return [...u32(content.length + 8), ...text(type), ...content];
}

const hex = (value: string) => value.match(/../g)!.map((pair) => parseInt(pair, 16));

export const SPS_SUB = hex("674d401eda0280bfe5c0440000030004000003007810");
export const SPS_MAIN = hex("67640029acb603c0113f2e022000000300200000070080");
export const SPS_RESTRICTED = hex("674d401eda0280bfe5c044000003000400000300783c58ba80");

export function initSegment(timescale: number, sps: number[] | null = SPS_SUB, codec = "avc1"): ArrayBuffer {
  const mdhd = mp4Box("mdhd", [0, 0, 0, 0], u32(0), u32(0), u32(timescale), u32(0), [0x55, 0xc4, 0, 0]);
  const avcC = sps ? mp4Box("avcC", [1, sps[1], sps[2], sps[3], 0xff, 0xe1], u16(sps.length), sps, [1], u16(0)) : [];
  const entry = mp4Box(codec, new Array(78).fill(0), avcC);
  const stsd = mp4Box("stsd", [0, 0, 0, 0], u32(1), entry);
  const trak = mp4Box("trak", mp4Box("mdia", mdhd, mp4Box("minf", mp4Box("stbl", stsd))));
  return new Uint8Array([...mp4Box("ftyp", text("iso5"), u32(512)), ...mp4Box("moov", trak)]).buffer;
}

export function fragment(start: number, version: 0 | 1 = 0, key?: boolean): ArrayBuffer {
  const time = version === 1 ? [...u32(Math.floor(start / 2 ** 32)), ...u32(start % 2 ** 32)] : u32(start);
  const traf = mp4Box("traf", key === undefined ? mp4Box("tfhd", [0, 0, 0, 0], u32(1)) : mp4Box("tfhd", [0, 2, 0, 0x38], u32(1), u32(0), u32(5), u32(key ? 0x2000000 : 0x1010000)), mp4Box("tfdt", [version, 0, 0, 0], time));
  return new Uint8Array([...mp4Box("moof", mp4Box("mfhd", [0, 0, 0, 0], u32(1)), traf), ...mp4Box("mdat", [0, 0, 0, 1, 0x65])]).buffer;
}
