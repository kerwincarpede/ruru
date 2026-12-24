import type { IncidentItem } from "../../app/api";
import AnswerButtons from "../../ui/AnswerButtons";
import { useReply } from "../useReply";

interface ReplyProps {
  item: IncidentItem;
  onAnswered?: () => void;
}

export default function Reply({ item, onAnswered }: ReplyProps) {
  const { reply, question } = useReply(item, onAnswered);
  return (
    <>
      <AnswerButtons wide answer={item.response} onAnswer={reply} />
      {question}
    </>
  );
}
