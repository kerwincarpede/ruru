import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { IncidentItem } from "../../app/api";
import { incidentAddress } from "../address";
import { keepOpen, keptOpen } from "../details/kept";
import { useDetail, type Details, type Read } from "../details";
import { closeOver, followPath, keptNow, openPath, visitNow, type Visit } from "../history";
import { layoutNow } from "../layout";
import { createPlace, type Place, type PlaceActions, type PlaceStore, type Target } from "./place";

const REST_MS = 140;
const CALM_MS = 300;

export interface Actions extends PlaceActions {
  begin: () => void;
  show: (id: string, target?: Target) => void;
}

export const PlaceContext = createContext<{ store: PlaceStore; details: Details; actions: Actions } | null>(null);

export function useMakePlace(items: IncidentItem[] | null, details: Details, visit: Visit) {
  const [store] = useState(() =>
    createPlace({
      panel: layoutNow() === "desk" && keptOpen(),
      detailOf: (id) => details.get(id).detail,
      moved: ({ id, at, camera }) => {
        const now = visitNow();
        if (now.page === "incidents" && !now.over && !now.report) followPath(incidentAddress(id), { at, camera });
      },
    }),
  );
  useEffect(() => details.subscribe(store.refresh), [details, store]);
  useEffect(() => store.stop, [store]);
  useEffect(() => {
    if (items) store.see(items);
  }, [store, items]);
  const { turn, page, incident } = visit;
  useEffect(() => {
    if (page !== "incidents" || !incident) return;
    const { at, camera } = keptNow() as { at?: number | null; camera?: string | null };
    if (at === undefined && incident === store.now().item?.id) return;
    store.arrive({ id: incident, at: at ?? null, camera: camera ?? null });
  }, [store, turn, page, incident]);

  return useMemo(() => {
    const actions: Actions = {
      ...store,
      showPanel: (open) => {
        store.showPanel(open);
        if (layoutNow() === "desk") keepOpen(open);
      },
      begin: () => {
        const { item, incidents } = store.now();
        const first = item ?? incidents[0];
        if (!first || visitNow().incident) return;
        followPath(incidentAddress(first.id));
        if (!item) store.arrive({ id: first.id, at: null, camera: null });
      },
      show: (id, target = {}) => {
        const now = visitNow();
        const kept = { at: target.at ?? null, camera: target.camera ?? null };
        const path = incidentAddress(id);
        store.choose(id, target);
        if (now.over && now.page === "incidents") closeOver({ path, kept });
        else if (now.page !== "incidents" || now.over || now.report) openPath(path, kept);
      },
    };
    return { store, details, actions };
  }, [store, details]);
}

function usePlaceContext() {
  const context = useContext(PlaceContext);
  if (!context) throw new Error("There is no place here.");
  return context;
}

export function usePlace(): Place {
  const { store } = usePlaceContext();
  return useSyncExternalStore(store.subscribe, store.now);
}

export function usePlacePart<T>(select: (place: Place) => T): T {
  const { store } = usePlaceContext();
  return useSyncExternalStore(store.subscribe, () => select(store.now()));
}

export function usePlaceStore(): PlaceStore {
  return usePlaceContext().store;
}

export function usePlaceActions(): Actions {
  return usePlaceContext().actions;
}

function useRested<T>(value: T): T {
  const [rested, setRested] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const now = Date.now();
    const wait = now - last.current > CALM_MS ? 0 : REST_MS;
    last.current = now;
    const timer = setTimeout(() => setRested(value), wait);
    return () => clearTimeout(timer);
  }, [value]);
  return rested;
}

export function useReadPlace(): Read {
  const { details } = usePlaceContext();
  const id = usePlacePart(({ item }) => item?.id ?? null);
  const asked = visitNow().incident;
  const over = usePlacePart(({ item }) => item !== null && item.ended !== null && item.doing === null);
  const newer = usePlacePart((place) => place.newer?.id ?? null);
  const older = usePlacePart((place) => place.older?.id ?? null);
  const rested = useRested(id ?? asked);
  const read = useDetail(rested, over);
  const known = read.detail !== null;
  useEffect(() => {
    if (!known || rested !== id) return;
    for (const next of [newer, older]) if (next && !details.get(next).detail) details.load(next).catch(() => {});
  }, [details, known, rested, id, newer, older]);
  return read;
}
