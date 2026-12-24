import { useEffect } from "react";
import { useDetails } from "../details";
import { ahead, unread } from "./moments";
import { pictures } from "./pictures";
import type { Place } from "./place";
import { usePlaceStore } from "./usePlace";

const HURRYING = 4;
const MOVING = 6;
const RESTING = 24;
const DETAILS_AHEAD = 4;
const DETAILS_AT_ONCE = 2;
const HURRY_MS = 120;
const REST_MS = 180;

const sparing = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

function wayFrom(before: Place, now: Place): 1 | -1 | null {
  if (before.item?.id !== now.item?.id) return (now.item?.started ?? 0) >= (before.item?.started ?? 0) ? 1 : -1;
  return before.index === now.index ? null : now.index > before.index ? 1 : -1;
}

export function useAhead(): void {
  const store = usePlaceStore();
  const details = useDetails();
  useEffect(() => {
    const detailOf = (id: string) => details.get(id).detail;
    let before = store.now();
    let way: 1 | -1 = before.live ? -1 : 1;
    let moved = 0;
    let asking = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;

    const aim = (most: number) => pictures.aim(ahead(store.now(), way, most, detailOf));
    const read = () => {
      for (const id of unread(store.now(), way, DETAILS_AHEAD, detailOf)) {
        if (asking >= DETAILS_AT_ONCE) return;
        if (details.get(id).error) continue;
        asking += 1;
        details
          .load(id)
          .catch(() => {})
          .finally(() => {
            asking -= 1;
            if (!stopped) read();
          });
      }
    };
    const settle = () => {
      clearTimeout(rest);
      rest = setTimeout(() => {
        if (!sparing()) aim(RESTING);
        read();
      }, REST_MS);
    };
    let stopped = false;
    const follow = () => {
      const now = store.now();
      if (now.poster === before.poster && now.item === before.item && now.detail === before.detail && now.moment === before.moment) return;
      way = wayFrom(before, now) ?? way;
      const hurrying = performance.now() - moved < HURRY_MS;
      moved = performance.now();
      before = now;
      aim(hurrying ? HURRYING : MOVING);
      if (now.detail) read();
      settle();
    };
    aim(MOVING);
    settle();
    const stop = store.subscribe(follow);
    return () => {
      stopped = true;
      stop();
      clearTimeout(rest);
      pictures.clear();
    };
  }, [store, details]);
}
