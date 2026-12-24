import type { Verdict } from "../app/api";
import Button from "./Button";

interface AnswerButtonsProps {
  answer: Verdict | null;
  onAnswer: (answer: Verdict) => void;
  wide?: boolean;
  disabled?: boolean;
}

export default function AnswerButtons({ answer, onAnswer, wide = false, disabled = false }: AnswerButtonsProps) {
  return (
    <div className={wide ? "answers is-wide" : "answers"} role="group" aria-label="Your answer">
      <Button kind="fine" icon="check" pressed={answer === "dismissed"} disabled={disabled} onClick={() => onAnswer("dismissed")}>
        All fine
      </Button>
      <Button kind="concern" icon="flag" pressed={answer === "confirmed"} disabled={disabled} onClick={() => onAnswer("confirmed")}>
        Real concern
      </Button>
    </div>
  );
}
