import { useCallback } from "react";
import type { IncidentItem, Verdict } from "../app/api";
import { reachNow } from "../app/reach";
import { showMessage } from "../ui/message";
import { VERDICTS } from "./incidentData";
import { answered, useAnswers, type Answers } from "./answers";

function said(count: number, verdict: Verdict): string {
  if (verdict === "confirmed") return "Marked a real concern";
  return count === 1 ? "Marked all fine" : `Marked ${count} all fine`;
}

const inShort = (count: number, verdict: Verdict) => (count === 1 ? VERDICTS[verdict] : `${count} all fine`);

function offerUndo(answers: Answers): void {
  const newest = answers.newest();
  if (!newest) return;
  const { ids, verdict, until } = newest;
  const undo = () => {
    answers.undo(ids);
    offerUndo(answers);
  };
  showMessage(said(ids.length, verdict), undo, until - Date.now(), inShort(ids.length, verdict));
}

export function useAnswer(): (items: IncidentItem[], verdict: Verdict) => boolean {
  const { answers } = useAnswers();
  return useCallback(
    (items, verdict) => {
      if (!reachNow().ok) {
        showMessage("Can’t reach Ruru, so nothing was saved.", undefined, undefined, "Not saved");
        return false;
      }
      if (!answers.give(items, verdict)) return false;
      offerUndo(answers);
      return true;
    },
    [answers],
  );
}

export function useAnswered<T extends IncidentItem>(item: T): T {
  return answered([item], useAnswers().given)[0];
}
