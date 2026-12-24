import { useState } from "react";
import type { IncidentItem, Verdict } from "../../app/api";
import Question from "../../ui/Question";
import { gesture } from "../gaze";
import { grave, SURE } from "../triage";
import { useAnswer } from "../useAnswer";

export function useReply(item: IncidentItem, onAnswered?: () => void) {
  const answer = useAnswer();
  const [asks, setAsks] = useState(false);
  const give = (verdict: Verdict) => {
    if (!answer([item], verdict)) return;
    gesture(verdict === "dismissed");
    onAnswered?.();
  };
  const reply = (verdict: Verdict) => {
    if (verdict === item.response) return;
    if (verdict === "dismissed" && grave(item)) setAsks(true);
    else give(verdict);
  };
  const question = asks && (
    <Question
      title={SURE}
      about={item.title}
      yes="Yes, all fine"
      icon="check"
      onNo={() => setAsks(false)}
      onYes={() => {
        setAsks(false);
        give("dismissed");
      }}
    />
  );
  return { reply, question };
}
