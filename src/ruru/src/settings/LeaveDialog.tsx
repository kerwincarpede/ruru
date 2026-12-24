import Question from "../ui/Question";

interface LeaveDialogProps {
  children?: string;
  onStay: () => void;
  onLeave: () => void;
}

export default function LeaveDialog({ children = "Your changes on this page have not been saved, and will be lost.", onStay, onLeave }: LeaveDialogProps) {
  return <Question danger title="Leave without saving?" about={children} yes="Leave" no="Stay" onYes={onLeave} onNo={onStay} />;
}
