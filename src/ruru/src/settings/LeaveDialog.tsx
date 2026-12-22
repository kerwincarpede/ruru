import Dialog from "../app/Dialog";

interface LeaveDialogProps {
  children?: string;
  onStay: () => void;
  onLeave: () => void;
}

export default function LeaveDialog({ children = "Your changes on this page have not been saved, and will be lost.", onStay, onLeave }: LeaveDialogProps) {
  return (
    <Dialog title="Leave without saving?" className="ask-dialog" onClose={onStay}>
      <p>{children}</p>
      <div className="dialog-foot">
        <button type="button" data-autofocus onClick={onStay}>
          Stay
        </button>
        <button type="button" className="is-danger" onClick={onLeave}>
          Leave
        </button>
      </div>
    </Dialog>
  );
}
