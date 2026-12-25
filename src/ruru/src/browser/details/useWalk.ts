import { useEffect, useRef, useState } from "react";
import type { IncidentDetail } from "../../app/api";
import { announce } from "../announce";
import { usePlaceActions, usePlacePart } from "../incidents/usePlace";
import { targetOf } from "./diagram";
import { stepNow } from "./now";

export const STEP_MS = 2600;

export function useWalk(detail: IncidentDetail, paused = false) {
  const steps = detail.report?.diagram?.steps ?? [];
  const { jump } = usePlaceActions();
  const [chosen, setChosen] = useState<number | null>(null);
  const [walk, setWalk] = useState<"off" | "going" | "held">("off");
  const placed = usePlacePart((place) => stepNow(detail, place));
  const current = chosen !== null && chosen < steps.length ? chosen : placed < 0 ? null : placed;
  const walking = walk !== "off" && current !== null;
  const going = walk === "going" && walking;

  const show = (index: number) => {
    const step = steps[index];
    const target = targetOf(step, detail);
    const picture = "picture" in target ? detail.pictures.find(({ token }) => token === target.picture) : undefined;
    const event = "event" in target ? detail.events[target.event] : undefined;
    const to = picture ?? event;
    jump(to?.at ?? step.at, to?.camera || undefined);
    setChosen(index);
  };
  const say = (index: number) => {
    show(index);
    announce(`Step ${index + 1}. ${steps[index].text}`);
  };
  const onward = useRef(() => {});
  useEffect(() => {
    onward.current = () => {
      const next = (current ?? -1) + 1;
      if (next >= steps.length) setWalk("held");
      else say(next);
    };
  });
  useEffect(() => {
    if (!going || paused) return;
    const timer = setTimeout(() => onward.current(), STEP_MS);
    return () => clearTimeout(timer);
  }, [going, paused, current]);

  return {
    current,
    chosen,
    walking,
    going,
    show,
    move: (by: -1 | 1) => {
      const next = (current ?? 0) + by;
      setWalk("held");
      if (next >= 0 && next < steps.length) say(next);
    },
    toggle: () => {
      if (!walking || (!going && current === steps.length - 1)) {
        say(0);
        setWalk("going");
      } else setWalk(going ? "held" : "going");
    },
    stop: () => {
      setWalk("off");
      setChosen(null);
    },
  };
}

export type Walk = ReturnType<typeof useWalk>;
