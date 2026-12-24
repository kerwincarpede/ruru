import { useCallback, useEffect, useRef } from "react";
import { keep, keptNow, landAt, visitNow } from "../history";
import type { Player } from "./player";
import type { TimeMap } from "./time";

export interface Left {
  at: number;
  inside: number;
  camera: string | null;
}

const NAME = "activity";
const APART = 2;

export function leftIn(path: string): Left | null {
  const left = keptNow()[NAME] as (Left & { path: string }) | undefined;
  return left?.path === path ? left : null;
}

export function useLeft(player: Player, path: string, map: TimeMap, camera: string | null = null, landing: { path: string; live: boolean } | null = null): () => void {
  const { path: beneath, live = false } = landing ?? {};
  const last = useRef<number | null>(null);
  const moved = useRef(false);
  const put = useCallback(() => {
    const { play } = player.now();
    last.current = play;
    moved.current = true;
    if (visitNow().path !== path) return;
    const at = map.toTime(play);
    keep(NAME, { path, at, inside: play - map.toPlay(at), camera });
  }, [player, path, map, camera]);
  useEffect(() => {
    last.current ??= player.now().play;
    return player.subscribe(() => {
      const { play, playing } = player.now();
      if (play !== last.current && (!playing || Math.abs(play - (last.current ?? 0)) > APART)) put();
    });
  }, [player, put]);
  useEffect(() => {
    if (beneath === undefined) return;
    return landAt(beneath, () => {
      const { play, playing } = player.now();
      if (!moved.current) return {};
      return live && (playing || play >= map.toPlay(map.last)) ? { at: null } : { at: map.toTime(play), camera };
    });
  }, [beneath, live, player, map, camera]);
  return put;
}
