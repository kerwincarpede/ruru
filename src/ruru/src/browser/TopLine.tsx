import { useEffect } from "react";
import { useReach } from "../app/reach";
import { clock } from "../app/times";
import { IconButton } from "../ui/Button";
import Icon from "../ui/Icon";
import { useAnswers } from "./answers";

export default function TopLine() {
  const { ok, last } = useReach();
  const { answers, given } = useAnswers();
  const failed = [...given.values()].filter(({ state }) => state === "failed");
  const unsaved = ok && failed.length > 0;
  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-offline", !ok);
    root.toggleAttribute("data-unsaved", unsaved);
    return () => {
      root.removeAttribute("data-offline");
      root.removeAttribute("data-unsaved");
    };
  }, [ok, unsaved]);
  return (
    <div className="offline" role="status" hidden={ok && !unsaved}>
      {!ok && (
        <>
          <Icon name="offline" />
          <span className="number">Can’t reach Ruru. Last updated {clock(last)}</span>
        </>
      )}
      {unsaved && (
        <>
          <Icon name="warning" />
          <span className="offline-title">{failed.length === 1 ? `Not saved: ${failed[0].title}` : `${failed.length} answers were not saved`}</span>
          <button type="button" className="offline-again" onClick={() => void answers.again()}>
            Try again
          </button>
          <IconButton icon="close" label="Leave it unanswered" kind="flat" onClick={answers.giveUp} />
        </>
      )}
    </div>
  );
}
