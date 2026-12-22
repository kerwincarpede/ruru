import { useEffect, useRef, useState } from "react";
import type { IncidentDetail } from "../app/api";
import { announce } from "./announce";
import { stepAt, targetOf, type Target } from "./diagram";
import type { Watching } from "./watching";

export const STEP_MS = 2600;

function shows(target: Target, incident: IncidentDetail, { look, clip }: Watching): boolean {
  if (clip) return false;
  if ("picture" in target) return look.picture === target.picture;
  return look.picture === null && look.at === ("event" in target ? incident.events[target.event].at : target.at);
}

export function useWalk(incident: IncidentDetail, watching: Watching) {
  const steps = incident.report?.diagram?.steps ?? [];
  const [chosen, setChosen] = useState<number | null>(null);
  const [walk, setWalk] = useState(false);
  const { look, clip } = watching;
  const step = chosen === null ? undefined : steps[chosen];
  const kept = step !== undefined && shows(targetOf(step, incident), incident, watching);
  const current = kept ? chosen : stepAt(steps, look.at, clip ? null : look.picture);
  const walking = walk && kept;

  const show = (index: number) => {
    const target = targetOf(steps[index], incident);
    if ("picture" in target) watching.showPicture(target.picture);
    else if ("event" in target) watching.showEvent(target.event);
    else watching.go(target.at, "step");
    setChosen(index);
  };
  const onward = useRef(() => {});
  useEffect(() => {
    onward.current = () => {
      const next = (chosen ?? 0) + 1;
      if (next >= steps.length) return setWalk(false);
      show(next);
      announce(`Step ${next + 1}. ${steps[next].text}`);
    };
  });
  useEffect(() => {
    if (!walking) return;
    const timer = window.setTimeout(() => onward.current(), STEP_MS);
    return () => window.clearTimeout(timer);
  }, [walking, chosen]);

  return {
    current,
    walking,
    show,
    stop: () => setWalk(false),
    begin: () => {
      show(0);
      setWalk(true);
      announce(`Step 1. ${steps[0].text}`);
    },
  };
}

export type Walk = ReturnType<typeof useWalk>;
