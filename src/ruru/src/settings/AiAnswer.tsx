import type { Assessment } from "../app/api";
import { LEVELS } from "./securityText";

export default function AiAnswer({ title, answer, remote }: { title: string; answer: Assessment | null; remote: boolean }) {
  const Title = remote ? "h4" : "h6";
  return (
    <section className="ai-answer" aria-label={title}>
      <Title>{title}</Title>
      <p className="ai-level">{answer?.threat ? LEVELS[answer.threat] : "Not assessed"}</p>
      {answer?.confidence && <p>Confidence: {answer.confidence}</p>}
      {answer?.seen && <p>{answer.seen}</p>}
      {answer?.why && <p>{answer.why}</p>}
      {answer?.model && <p className="field-hint">{answer.model}</p>}
    </section>
  );
}
