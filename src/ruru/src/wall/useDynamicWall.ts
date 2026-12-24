import { useCallback, useEffect, useMemo, useState } from "react";
import type { Activity } from "../app/api";
import { IDLE, dismissDynamic, dynamicView, nextExpiry, stepDynamic, type DynamicState, type DynamicView } from "./heroes";

const OVERVIEW: DynamicView = { kind: "overview" };

interface DynamicWallOptions {
  enabled: boolean;
  cameras: string[];
  activity: Activity;
  activityAt: number;
  priority: string[];
  ignored: string[];
  reset: string;
}

interface Stepped {
  enabled: boolean;
  cameras: string[];
  activity: Activity;
  priority: string[];
  ignored: string[];
  reset: string;
  now: number;
  state: DynamicState;
}

export function useDynamicWall({ enabled, cameras, activity, activityAt, priority, ignored, reset }: DynamicWallOptions): [DynamicView, () => void] {
  const [clock, setClock] = useState(activityAt);
  const now = Math.max(clock, activityAt);
  const [stepped, setStepped] = useState<Stepped>({ enabled, cameras, activity, priority, ignored, reset, now, state: IDLE });
  if (stepped.enabled !== enabled || stepped.cameras !== cameras || stepped.activity !== activity || stepped.priority !== priority || stepped.ignored !== ignored || stepped.reset !== reset || stepped.now !== now) {
    const fresh = !enabled || stepped.reset !== reset;
    const state = fresh ? IDLE : stepDynamic(stepped.state, { cameras, activity, priority, ignored, now });
    setStepped({ enabled, cameras, activity, priority, ignored, reset, now, state });
  }

  const due = nextExpiry(stepped.state, { cameras, activity, priority, ignored, now });
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => setClock(Math.max(Date.now(), due)), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due]);

  const dismiss = useCallback(() => setStepped((last) => ({ ...last, state: dismissDynamic(last.state, last) })), []);
  const key = enabled ? JSON.stringify(dynamicView(stepped.state)) : null;
  const view = useMemo(() => (key === null ? OVERVIEW : (JSON.parse(key) as DynamicView)), [key]);
  return [view, dismiss];
}
