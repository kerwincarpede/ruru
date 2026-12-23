import "./ui.css";
import { useMessage } from "./message";

export default function Message() {
  const shown = useMessage();
  return (
    <>
      <p className="visually-hidden" role="status">
        {shown?.text}
      </p>
      {shown && (
        <div key={shown.id} className={shown.action ? "message has-undo" : "message"}>
          <span aria-hidden="true">{shown.text}</span>
          {shown.action && (
            <button type="button" onClick={shown.action.run}>
              {shown.action.label}
            </button>
          )}
        </div>
      )}
    </>
  );
}
