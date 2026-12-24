import { useEffect, useState } from "react";
import { ruruStatus, type RuruStatus, type UpdateChannel } from "../../app/api";
import { checkForUpdate } from "../../app/updates";
import { reachNow, useReach } from "../../app/reach";
import type { Release } from "../health";
import { useLive } from "../useLive";

export const STATUS_MS = 5000;
export const RELEASE_MS = 10 * 60 * 1000;
const KEPT_MS = 60_000;

let last: { status: RuruStatus; at: number } | null = null;

export function forgetStatus(): void {
  last = null;
}

const ask = () =>
  ruruStatus().then((status) => {
    last = { status, at: Date.now() };
    return status;
  });

export function useStatus(): { status: RuruStatus | null; at: number; error: string | null } {
  const { value, at, error } = useLive(ask, STATUS_MS);
  const [kept] = useState(() => (last && (!reachNow().ok || Date.now() - last.at < KEPT_MS) ? last : null));
  const { ok } = useReach();
  return value || (error && ok) || !kept ? { status: value, at, error } : { status: kept.status, at: kept.at / 1000, error };
}

export function useRelease(installed: string | undefined, at: number, channel: UpdateChannel, release: Release | null, onRelease: (release: Release) => void): Release | null {
  const current = release?.channel === channel && release.installed === installed && at * 1000 - release.at < RELEASE_MS ? release : null;
  const checked = current !== null;
  useEffect(() => {
    if (!installed || checked) return;
    let stopped = false;
    const found = (version: Release["version"]) => {
      if (!stopped) onRelease({ channel, installed, at: Date.now(), version });
    };
    checkForUpdate().then(
      (update) => found(update?.version ?? null),
      () => found(undefined),
    );
    return () => {
      stopped = true;
    };
  }, [channel, installed, checked, onRelease]);
  return current;
}
