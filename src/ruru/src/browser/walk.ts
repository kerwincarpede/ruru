import { useEffect, useRef, useState } from "react";
import type { IncidentDetail } from "../app/api";
import { announce } from "./announce";
import { stepAt, targetOf, type Target } from "./details/diagram";
import type { Watching } from "./watching";

export const STEP_MS = 2600;

function shows(target: Target, incident: IncidentDetail, { look, clip }: Watching): boolean {
  if (clip) return false;
  if ("picture" in target) return look.picture === target.picture;
  return look.picture === null && look.at === ("event" in target ? incident.events[target.event].at : Math.min(target.at, incident.ended ?? Infinity));
}

export function useWalk(incident: IncidentDetail, watching: Watching) {
  const steps = incident.report?.diagram?.steps ?? [];
  const [chosen, setChosen] = useState<number | null>(null);
  const [walk, setWalk] = useState<"off" | "going" | "held">("off");
  const { look, clip } = watching;
  const step = chosen === null ? undefined : steps[chosen];
  const kept = step !== undefined && shows(targetOf(step, incident), incident, watching);
  const current = kept ? chosen : stepAt(steps, look.at, clip ? null : look.picture);
  const walking = walk !== "off" && kept;
  const going = walk === "going" && kept;

  const show = (index: number) => {
    const target = targetOf(steps[index], incident);
    if ("picture" in target) watching.showPicture(target.picture);
    else if ("event" in target) watching.showEvent(target.event);
    else watching.go(target.at, "step");
    setChosen(index);
  };
  const say = (index: number) => {
    show(index);
    announce(`Step ${index + 1}. ${steps[index].text}`);
  };
  const begin = () => {
    say(0);
    setWalk("going");
  };
  const onward = useRef(() => {});
  useEffect(() => {
    onward.current = () => {
      const next = (chosen ?? 0) + 1;
      if (next >= steps.length) setWalk("held");
      else say(next);
    };
  });
  useEffect(() => {
    if (!going) return;
    const timer = window.setTimeout(() => onward.current(), STEP_MS);
    return () => window.clearTimeout(timer);
  }, [going, chosen]);

  return {
    current,
    walking,
    going,
    show: (index: number) => {
      if (!walking) setWalk("off");
      show(index);
    },
    move: (by: -1 | 1) => {
      const next = (current ?? 0) + by;
      setWalk("held");
      if (next >= 0 && next < steps.length) say(next);
    },
    toggle: () => {
      if (!walking || (!going && current === steps.length - 1)) begin();
      else setWalk(going ? "held" : "going");
    },
    stop: () => setWalk("off"),
    begin,
  };
}

export type Walk = ReturnType<typeof useWalk>;
