import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heard, lost } from "../../app/reach";
import { AGAIN_MS, AT_ONCE, createPictures, DECODED, LONGEST_MS, Missing, pictureKey, SMALL_WIDTH, URGENT, type Source } from "./pictures";

interface Asked {
  address: string;
  signal: AbortSignal;
  give: (file?: Blob) => void;
  fail: (error?: Error) => void;
}

let asked: Asked[];
let decoded: string[];
let closed: number;

const flush = () => vi.advanceTimersByTimeAsync(0);
const named = (name: string, size = 1000) => ({ called: name, size }) as unknown as Blob;
const image = (width: number, height: number) => ({ width, height, close: () => (closed += 1) }) as unknown as ImageBitmap;
const key = (n: number) => pictureKey("one", `${n}`);
const token = ({ address }: Asked) => address.split("/").pop();

const source = (more: Partial<Source> = {}): Source => ({
  load: (address, signal) =>
    new Promise((give, fail) => {
      asked.push({ address, signal, give: (file = named(address)) => give(file), fail: (error = new Error("No")) => fail(error) });
      signal.addEventListener("abort", () => fail(new Error("Stopped")));
    }),
  decode: async (file) => {
    decoded.push((file as unknown as { called: string }).called);
    return image(1280, 720);
  },
  shrink: async (_, width) => image(width, 180),
  ...more,
});

async function giveAll() {
  for (let at = 0; at < asked.length; at += 1) {
    asked[at].give();
    await flush();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  decoded = [];
  closed = 0;
});
afterEach(() => vi.useRealTimers());

describe("pictures", () => {
  it("shows a picture when it came, and asks for it once", async () => {
    const pictures = createPictures(source());
    const told = vi.fn();
    const stop = pictures.subscribe(key(1), told);
    pictures.aim([key(1)]);
    pictures.aim([key(1)]);
    expect(pictures.seen(key(1))).toEqual({ full: null, small: null, failed: false });
    await giveAll();
    expect(pictures.seen(key(1)).full).toMatchObject({ width: 1280 });
    expect(pictures.seen(key(1)).small).toMatchObject({ width: SMALL_WIDTH });
    expect(told).toHaveBeenCalledTimes(2);
    stop();
    pictures.aim([key(1)]);
    await flush();
    expect(asked).toHaveLength(1);
  });

  it("asks for few at once, the one looked at first", async () => {
    const pictures = createPictures(source());
    pictures.aim(Array.from({ length: 30 }, (_, n) => key(n)));
    expect(asked).toHaveLength(AT_ONCE);
    expect(token(asked[0])).toContain("0");
    pictures.aim([key(90)]);
    expect(asked).toHaveLength(AT_ONCE + 1);
    expect(token(asked[AT_ONCE])).toContain("90");
  });

  it("gives up one that is no longer wanted when the finger is faster than the network", async () => {
    const pictures = createPictures(source());
    pictures.aim(Array.from({ length: 10 }, (_, n) => key(n)));
    for (let n = 100; n < 110; n += 1) {
      pictures.aim([key(n)]);
      await flush();
      expect(pictures.held().active).toBeLessThanOrEqual(AT_ONCE + URGENT);
    }
    expect(asked.filter(({ signal }) => signal.aborted).length).toBeGreaterThan(0);
    expect(asked.some((one) => token(one)?.includes("109") && !one.signal.aborted)).toBe(true);
  });

  it("holds a bounded number, and keeps those in view", async () => {
    const pictures = createPictures(source({ load: async (address) => named(address, 1024 * 1024) }));
    const release = pictures.keep(key(0));
    for (let n = 1; n < 200; n += 1) {
      pictures.aim([key(n)]);
      await flush();
    }
    const { files, fulls, smalls } = pictures.held();
    expect(files).toBeLessThanOrEqual(48);
    expect(fulls).toBeLessThanOrEqual(DECODED * 2);
    expect(fulls).toBeGreaterThanOrEqual(3);
    expect(smalls).toBeLessThanOrEqual(120);
    expect(closed).toBeGreaterThan(200);
    expect(pictures.seen(key(0)).small).not.toBeNull();
    expect(pictures.seen(key(199)).full).not.toBeNull();
    release();
  });

  it("makes only a small one for a picture in the list", async () => {
    const pictures = createPictures(source());
    const [one, two] = [pictures.keep(key(1)), pictures.keep(key(1))];
    await giveAll();
    expect(decoded).toEqual([]);
    expect(pictures.seen(key(1)).small).not.toBeNull();
    one();
    two();
    expect(asked).toHaveLength(1);
  });

  it("makes a large one too for a list that shows it large, from the one file", async () => {
    const pictures = createPictures(source());
    const small = pictures.keep(key(1));
    await giveAll();
    expect(pictures.seen(key(1)).full).toBeNull();
    const drop = pictures.keep(key(1), true);
    await flush();
    expect(pictures.seen(key(1)).full).toMatchObject({ width: 1280 });
    pictures.aim(Array.from({ length: 30 }, (_, n) => key(n + 2)));
    await giveAll();
    expect(pictures.seen(key(1)).full).not.toBeNull();
    expect(asked.filter((one) => token(one) === token(asked[0]))).toHaveLength(1);
    drop();
    small();
    pictures.aim(Array.from({ length: 30 }, (_, n) => key(n + 40)));
    await giveAll();
    expect(pictures.seen(key(1)).full).toBeNull();
  });

  it("says when one is not there, and never asks again", async () => {
    const pictures = createPictures(source());
    pictures.aim([key(1)]);
    asked[0].fail(new Missing());
    await flush();
    expect(pictures.seen(key(1)).failed).toBe(true);
    await vi.advanceTimersByTimeAsync(AGAIN_MS * 3);
    expect(asked).toHaveLength(1);
  });

  it("tries again a while after the network failed", async () => {
    const pictures = createPictures(source());
    pictures.aim([key(1)]);
    asked[0].fail();
    await flush();
    expect(pictures.seen(key(1)).failed).toBe(true);
    await vi.advanceTimersByTimeAsync(AGAIN_MS + 20);
    expect(asked).toHaveLength(2);
    asked[1].give();
    await flush();
    expect(pictures.seen(key(1))).toMatchObject({ failed: false, full: { width: 1280 } });
  });

  it("asks less and less while the network fails, and at once when Ruru is back", async () => {
    const load = vi.fn(async () => Promise.reject(new Error("No")));
    const pictures = createPictures(source({ load }));
    pictures.aim([key(1)]);
    await vi.advanceTimersByTimeAsync(10 * LONGEST_MS);
    expect(load.mock.calls.length).toBeGreaterThan(8);
    expect(load.mock.calls.length).toBeLessThan(16);
    lost();
    load.mockClear();
    await vi.advanceTimersByTimeAsync(10 * LONGEST_MS);
    expect(load).not.toHaveBeenCalled();
    heard();
    expect(load).toHaveBeenCalledOnce();
  });

  it("asks for nothing while the page is hidden", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const pictures = createPictures(source());
    pictures.aim([key(1)]);
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
    expect(asked).toHaveLength(0);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(asked).toHaveLength(1);
    hidden.mockRestore();
  });

  it.each([
    [2560, 1440],
    [3840, 2160],
  ])("reads each large one once and then rests, at %i by %i", async (width, height) => {
    const decode = vi.fn(async () => image(width, height));
    const pictures = createPictures(source({ load: async (address) => named(address), decode }));
    pictures.aim(Array.from({ length: 24 }, (_, n) => key(n)));
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
    expect(decode.mock.calls.length).toBeLessThanOrEqual(DECODED);
    expect(pictures.held().fulls).toBeLessThanOrEqual(DECODED);
    expect(pictures.seen(key(0)).full).not.toBeNull();
  });

  it("makes the small one from the file when the large one is gone meanwhile", async () => {
    const shrink = vi.fn(async (_: Blob | ImageBitmap, width: number) => image(width, 180)).mockRejectedValueOnce(new Error("Closed"));
    const pictures = createPictures(source({ shrink }));
    pictures.aim([key(1)]);
    await giveAll();
    expect(shrink).toHaveBeenCalledTimes(2);
    expect(pictures.seen(key(1))).toMatchObject({ failed: false, small: { width: SMALL_WIDTH } });
  });

  it("says so when a picture can't be read, and works it only once", async () => {
    let tries = 0;
    const broken = async () => {
      tries += 1;
      throw new Error("Not a picture");
    };
    const pictures = createPictures(source({ decode: broken, shrink: broken }));
    pictures.aim([key(1)]);
    await giveAll();
    pictures.aim([key(1), key(2)]);
    await flush();
    expect(pictures.seen(key(1)).failed).toBe(true);
    expect(tries).toBe(1);
  });

  it("lets go of everything, also of what is still on its way", async () => {
    let finish: (made: ImageBitmap) => void = () => {};
    const pictures = createPictures(source({ decode: () => new Promise((give) => (finish = give)) }));
    pictures.aim([key(1), key(2)]);
    asked[0].give();
    await flush();
    pictures.clear();
    finish(image(1280, 720));
    await flush();
    expect(closed).toBe(1);
    expect(asked[1].signal.aborted).toBe(true);
    expect(pictures.held()).toEqual({ files: 0, fulls: 0, smalls: 0, active: 0 });
    expect(pictures.seen(key(1)).full).toBeNull();
  });
});

describe("pictures from Ruru", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads them from their own address, and makes them small", async () => {
    const wanted: string[] = [];
    vi.stubGlobal("fetch", async (address: string) => {
      wanted.push(address);
      if (address.includes("gone")) return new Response("", { status: 404 });
      if (address.includes("bad")) return new Response("", { status: 502 });
      return new Response(new Blob(["x"]));
    });
    vi.stubGlobal("createImageBitmap", async (_: unknown, options?: { resizeWidth: number }) => image(options?.resizeWidth ?? 1280, 720));
    const pictures = createPictures();
    pictures.aim([pictureKey("a1", "good"), pictureKey("a1", "gone"), pictureKey("a1", "bad")]);
    await vi.waitFor(() => expect(pictures.seen("a1/good").small).toMatchObject({ width: SMALL_WIDTH }));
    expect(wanted).toHaveLength(3);
    expect(wanted[0]).toContain("a1");
    expect(pictures.seen("a1/gone").failed).toBe(true);
    expect(pictures.seen("a1/bad").failed).toBe(true);
    pictures.clear();
  });

  it("shrinks by hand where the browser can't", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Blob(["x"])));
    const draw = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: draw } as never);
    vi.stubGlobal("createImageBitmap", async (from: unknown) => (from instanceof HTMLCanvasElement ? image(from.width, from.height) : image(1280, 720)));
    const pictures = createPictures();
    const release = pictures.keep("a1/one");
    await vi.waitFor(() => expect(pictures.seen("a1/one").small).toMatchObject({ width: SMALL_WIDTH, height: 180 }));
    expect(draw).toHaveBeenCalled();
    release();
    pictures.clear();
    vi.restoreAllMocks();
  });
});
