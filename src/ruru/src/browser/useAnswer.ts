import { useCallback, useEffect } from "react";
import type { IncidentItem, Verdict } from "../app/api";
import { reachNow } from "../app/reach";
import { showMessage } from "../ui/message";
import { answered, useAnswers } from "./answers";

function said(count: number, verdict: Verdict): string {
  if (verdict === "confirmed") return "Marked a real concern";
  return count === 1 ? "Marked all fine" : `Marked ${count} all fine`;
}

export function useAnswer(): (items: IncidentItem[], verdict: Verdict) => boolean {
  const { answers } = useAnswers();
  return useCallback(
    (items, verdict) => {
      if (!reachNow().ok) {
        showMessage("Can’t reach Ruru, so nothing was saved.");
        return false;
      }
      if (!answers.give(items, verdict, items.length > 1, true)) return false;
      showMessage(said(items.length, verdict), () => answers.undo(items.map(({ id }) => id)));
      return true;
    },
    [answers],
  );
}

export function useAnswered<T extends IncidentItem>(item: T): T {
  return answered([item], useAnswers().given)[0];
}

export function useFailedAnswers(): void {
  const { answers, given } = useAnswers();
  const lost = [...given.values()].filter(({ state, told }) => state === "failed" && told);
  const text = lost.length === 1 ? `Not saved: ${lost[0].title}` : `${lost.length} answers were not saved`;
  const some = lost.length > 0;
  useEffect(() => {
    if (some) showMessage(text, () => void answers.again(), "Try again");
  }, [answers, some, text]);
}
