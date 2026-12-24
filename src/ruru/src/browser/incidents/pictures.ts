import { onReach, reachNow } from "../../app/reach";
import { pictureAddress } from "../incidentData";

export const AT_ONCE = 4;
export const URGENT = 2;
export const DECODED = 8;
export const SMALL_WIDTH = 320;
export const AGAIN_MS = 4000;
export const LONGEST_MS = 60_000;

const MOST_FILES = 240;
const MOST_FILE_BYTES = 48 * 1024 * 1024;
const MOST_DECODED_BYTES = 64 * 1024 * 1024;
const MOST_SMALL = 120;
const LEAST_DECODED = 3;
const DECODERS = 3;
const SOON = 3;
const NOT_THERE = [404, 410, 422];

export interface Seen {
  full: ImageBitmap | null;
  small: ImageBitmap | null;
  failed: boolean;
}

export interface Source {
  load: (address: string, signal: AbortSignal) => Promise<Blob>;
  decode: (file: Blob) => Promise<ImageBitmap>;
  shrink: (from: Blob | ImageBitmap, width: number) => Promise<ImageBitmap>;
}

export class Missing extends Error {}

export const pictureKey = (id: string, token: string) => `${id}/${token}`;

export function addressOf(key: string): string {
  const [id, token] = key.split("/");
  return pictureAddress(id, token);
}

async function shrinkByHand(from: ImageBitmap, width: number): Promise<ImageBitmap> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.max(1, Math.round((from.height * width) / from.width));
  canvas.getContext("2d")?.drawImage(from, 0, 0, canvas.width, canvas.height);
  return createImageBitmap(canvas);
}

const network: Source = {
  load: async (address, signal) => {
    const response = await fetch(address, { signal });
    if (response.ok) return response.blob();
    if (NOT_THERE.includes(response.status)) throw new Missing();
    throw new Error(response.statusText);
  },
  decode: (file) => createImageBitmap(file),
  shrink: async (from, width) => {
    const small = await (from instanceof Blob ? createImageBitmap(from, { resizeWidth: width, resizeQuality: "medium" }) : createImageBitmap(from, { resizeWidth: width, resizeQuality: "medium" })).catch(() => null);
    if (small && small.width <= width * 2) return small;
    const whole = small ?? (from instanceof Blob ? await createImageBitmap(from) : from);
    const made = await shrinkByHand(whole, width);
    if (whole !== from) whole.close();
    return made;
  },
};

const bytesOf = ({ width, height }: ImageBitmap) => width * height * 4;

export function createPictures(source: Source = network) {
  const files = new Map<string, Blob>();
  const fulls = new Map<string, ImageBitmap>();
  const smalls = new Map<string, ImageBitmap>();
  const failures = new Map<string, number>();
  const tries = new Map<string, number>();
  const kept = new Map<string, number>();
  const large = new Map<string, number>();
  const active = new Map<string, AbortController>();
  const working = new Set<string>();
  const undecoded = new Set<string>();
  const unshrunk = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  let wish: string[] = [];
  let retry: ReturnType<typeof setTimeout> | undefined;
  let life = 0;
  let largest = 1;

  const tell = (key: string) => {
    for (const listener of [...(listeners.get(key) ?? [])]) listener();
  };
  const touch = <T>(among: Map<string, T>, key: string, value: T) => {
    among.delete(key);
    among.set(key, value);
  };
  const wanted = (key: string) => kept.has(key) || wish.includes(key);
  const room = () => Math.min(DECODED, Math.max(LEAST_DECODED, Math.floor(MOST_DECODED_BYTES / largest)));
  const near = (key: string) => large.has(key) || wish.slice(0, room()).includes(key);

  const tidy = () => {
    let bytes = [...files.values()].reduce((sum, file) => sum + file.size, 0);
    for (const [key, file] of files) {
      if (files.size <= MOST_FILES && bytes <= MOST_FILE_BYTES) break;
      if (wish.slice(0, DECODED).includes(key)) continue;
      files.delete(key);
      bytes -= file.size;
    }
    let decoded = [...fulls.values()].reduce((sum, full) => sum + bytesOf(full), 0);
    for (const [key, full] of fulls) {
      if (fulls.size <= LEAST_DECODED || (decoded <= MOST_DECODED_BYTES && fulls.size <= DECODED * 2)) break;
      if (near(key) || working.has(key)) continue;
      fulls.delete(key);
      decoded -= bytesOf(full);
      full.close();
    }
    for (const [key, small] of smalls) {
      if (smalls.size <= MOST_SMALL) break;
      if (kept.has(key) || working.has(key)) continue;
      smalls.delete(key);
      small.close();
    }
  };

  const undone = (key: string) => files.has(key) && !working.has(key) && ((near(key) && !fulls.has(key) && !undecoded.has(key)) || (!smalls.has(key) && !unshrunk.has(key)));

  const work = async (key: string) => {
    const file = files.get(key);
    if (!file || !undone(key)) return;
    working.add(key);
    const born = life;
    const mine = (image: ImageBitmap) => {
      if (born === life) return true;
      image.close();
      return false;
    };
    try {
      let full = fulls.get(key) ?? null;
      if (near(key) && !full && !undecoded.has(key)) {
        full = await source.decode(file);
        if (!mine(full)) return;
        largest = Math.max(largest, bytesOf(full));
        touch(fulls, key, full);
        tell(key);
      }
      if (!smalls.has(key)) {
        const whole = full && fulls.get(key) === full ? full : file;
        const small = await source.shrink(whole, SMALL_WIDTH).catch((problem) => {
          if (whole === file) throw problem;
          return source.shrink(file, SMALL_WIDTH);
        });
        if (!mine(small)) return;
        touch(smalls, key, small);
        tell(key);
      }
    } catch {
      if (born !== life) return;
      if (!fulls.has(key)) undecoded.add(key);
      unshrunk.add(key);
      if (!smalls.has(key) && !fulls.has(key)) {
        files.delete(key);
        failures.set(key, Infinity);
        tell(key);
      }
    }
    working.delete(key);
    tidy();
    next();
  };

  const ask = async (key: string) => {
    const asked = new AbortController();
    active.set(key, asked);
    try {
      const file = await source.load(addressOf(key), asked.signal);
      if (asked.signal.aborted) return;
      failures.delete(key);
      tries.delete(key);
      touch(files, key, file);
      undecoded.delete(key);
      unshrunk.delete(key);
      if (active.get(key) === asked) active.delete(key);
    } catch (failure) {
      if (active.get(key) === asked) active.delete(key);
      if (!asked.signal.aborted) {
        const wait = Math.min(LONGEST_MS, AGAIN_MS * 2 ** (tries.get(key) ?? 0));
        tries.set(key, (tries.get(key) ?? 0) + 1);
        failures.set(key, failure instanceof Missing ? Infinity : Date.now() + wait);
        later();
        tell(key);
      }
    }
    next();
  };

  function later(): void {
    clearTimeout(retry);
    const now = Date.now();
    const soonest = Math.min(...[...failures].filter(([key, at]) => at > now && wanted(key)).map(([, at]) => at));
    if (soonest === Infinity) return;
    retry = setTimeout(() => {
      next();
      later();
    }, soonest - now + 10);
  }

  const lacks = (key: string, enough: boolean) => !files.has(key) && !enough && !active.has(key) && (failures.get(key) ?? 0) <= Date.now();
  const wishes = (key: string) => lacks(key, fulls.has(key));
  const count = (among: Map<string, number>, key: string) => {
    among.set(key, (among.get(key) ?? 0) + 1);
    return () => {
      const left = (among.get(key) ?? 1) - 1;
      if (left > 0) among.set(key, left);
      else among.delete(key);
    };
  };

  function load(): void {
    if (document.hidden || !reachNow().ok) return;
    const small = [...kept.keys()].filter((key) => (large.has(key) ? wishes(key) : lacks(key, smalls.has(key))));
    const order = [...wish.slice(0, SOON).filter(wishes), ...small, ...wish.slice(SOON).filter(wishes)];
    for (const key of new Set(order)) {
      if (active.size >= AT_ONCE) break;
      void ask(key);
    }
    const [now] = wish;
    if (now && wishes(now)) {
      if (active.size >= AT_ONCE + URGENT) {
        const stale = [...active.keys()].find((key) => !wanted(key));
        active.get(stale ?? "")?.abort();
        active.delete(stale ?? "");
      }
      if (active.size < AT_ONCE + URGENT) void ask(now);
    }
  }

  function next(): void {
    load();
    for (const key of [...large.keys(), ...wish.slice(0, DECODED), ...kept.keys()]) {
      if (working.size >= DECODERS) break;
      if (undone(key)) void work(key);
    }
  }

  const wake = () => {
    if (document.hidden || !reachNow().ok) return;
    for (const [key, at] of failures) if (at !== Infinity) failures.delete(key);
    tries.clear();
    next();
  };
  document.addEventListener("visibilitychange", wake);
  onReach(wake);

  return {
    aim: (keys: string[]) => {
      wish = [...new Set(keys)];
      for (const key of wish.slice(0, DECODED).reverse()) {
        const full = fulls.get(key);
        if (full) touch(fulls, key, full);
      }
      next();
      later();
    },
    keep: (key: string, whole = false) => {
      const drops = [count(kept, key), ...(whole ? [count(large, key)] : [])];
      next();
      later();
      return () => drops.forEach((drop) => drop());
    },
    seen: (key: string): Seen => ({ full: fulls.get(key) ?? null, small: smalls.get(key) ?? null, failed: failures.has(key) && !active.has(key) }),
    subscribe: (key: string, listener: () => void) => {
      const here = listeners.get(key) ?? new Set();
      listeners.set(key, here.add(listener));
      return () => {
        here.delete(listener);
        if (here.size === 0 && listeners.get(key) === here) listeners.delete(key);
      };
    },
    held: () => ({ files: files.size, fulls: fulls.size, smalls: smalls.size, active: active.size }),
    clear: () => {
      clearTimeout(retry);
      life += 1;
      wish = [];
      largest = 1;
      working.clear();
      kept.clear();
      large.clear();
      for (const asked of active.values()) asked.abort();
      for (const image of [...fulls.values(), ...smalls.values()]) image.close();
      for (const all of [active, files, fulls, smalls, failures, tries, undecoded, unshrunk]) all.clear();
    },
  };
}

export type Pictures = ReturnType<typeof createPictures>;

export const pictures = createPictures();
