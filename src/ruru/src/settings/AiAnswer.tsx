import type { Assessment } from "../app/api";
import { LEVELS } from "./securityText";

export default function AiAnswer({ title, answer }: { title: string; answer: Assessment | null }) {
  return (
    <section className="settings-answer" aria-label={title}>
      <h6>{title}</h6>
      <p className="settings-answer-level">{answer?.threat ? LEVELS[answer.threat] : "Not assessed"}</p>
      {answer?.confidence && <p>Confidence: {answer.confidence}</p>}
      {answer?.seen && <p>{answer.seen}</p>}
      {answer?.why && <p>{answer.why}</p>}
      {answer?.model && <p className="settings-answer-model">{answer.model}</p>}
    </section>
  );
}
