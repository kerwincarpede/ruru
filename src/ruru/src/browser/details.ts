import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { securityIncident, type IncidentDetail } from "../app/api";
import { SignedOut } from "../app/bridge";
import { message } from "../settings/securityText";
import { unfinished } from "./following";
import { LIVE_MS, useLive } from "./useLive";

export const SETTLED_MS = 15_000;
const HELD = 60;

export interface Read {
  detail: IncidentDetail | null;
  at: number;
  error: string | null;
}

const NOTHING: Read = { detail: null, at: 0, error: null };

export function createDetails(ask = securityIncident) {
  let read: ReadonlyMap<string, Read> = new Map();
  const asked = new Map<string, Promise<IncidentDetail>>();
  const cutting = new Set<string>();
  const listeners = new Set<() => void>();

  const tell = (next: ReadonlyMap<string, Read>) => {
    read = next;
    for (const listener of [...listeners]) listener();
  };
  const without = (id: string) => new Map([...read].filter(([known]) => known !== id));
  const put = (id: string, now: Read) => {
    const next = without(id).set(id, now);
    for (const old of next.keys()) {
      if (next.size <= HELD) break;
      next.delete(old);
    }
    tell(next);
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    all: () => read,
    cutting: (id: string) => cutting.has(id),
    setCutting: (id: string, busy: boolean) => {
      if (busy) cutting.add(id);
      else cutting.delete(id);
      tell(read);
    },
    get: (id: string | null): Read => (id === null ? NOTHING : (read.get(id) ?? NOTHING)),
    forget: (id: string) => {
      asked.delete(id);
      tell(without(id));
    },
    replace: (detail: IncidentDetail) => {
      asked.delete(detail.id);
      put(detail.id, { detail, at: Date.now() / 1000, error: null });
    },
    load: (id: string): Promise<IncidentDetail> => {
      const already = asked.get(id);
      if (already) return already;
      const question = ask(id).then(
        (detail) => {
          if (asked.get(id) !== question) return detail;
          asked.delete(id);
          put(id, { detail, at: Date.now() / 1000, error: null });
          return detail;
        },
        (failure: unknown) => {
          if (asked.get(id) !== question) throw failure;
          asked.delete(id);
          if (!(failure instanceof SignedOut)) put(id, { ...(read.get(id) ?? NOTHING), error: message(failure) });
          throw failure;
        },
      );
      asked.set(id, question);
      return question;
    },
  };
}

export type Details = ReturnType<typeof createDetails>;

export const DetailsContext = createContext<Details | null>(null);

export function useDetails(): Details {
  const [spare] = useState(createDetails);
  return useContext(DetailsContext) ?? spare;
}

export function useKnownDetail(id: string | null): IncidentDetail | null {
  const details = useDetails();
  return useSyncExternalStore(details.subscribe, () => details.get(id).detail);
}

const nothing = () => Promise.resolve(null);

export function useDetail(id: string | null, settled = false): Read {
  const details = useDetails();
  const read = useSyncExternalStore(details.subscribe, () => details.get(id));
  const load = useCallback(() => (id === null ? Promise.resolve(null) : details.load(id)), [details, id]);
  const over = read.detail ? !unfinished(read.detail) : settled;
  useLive(id === null ? nothing : load, over ? SETTLED_MS : LIVE_MS, id !== null);
  return read;
}

export function useDetailsOf(ids: string[]): ReadonlyMap<string, Read> {
  const details = useDetails();
  const read = useSyncExternalStore(details.subscribe, details.all);
  const wanted = ids.join(" ");
  useEffect(() => {
    for (const id of wanted.split(" ")) if (id && !details.get(id).detail) details.load(id).catch(() => {});
  }, [details, wanted]);
  return read;
}
