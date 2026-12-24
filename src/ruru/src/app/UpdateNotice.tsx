import "./update.css";
import type { UpdateStatus } from "./updates";
import Button from "../ui/Button";

interface Props {
  status: UpdateStatus;
  onClose: () => void;
}

export default function UpdateNotice({ status, onClose }: Props) {
  if (status.state === "downloading") {
    const { percent } = status;
    return (
      <section className="update is-status" role="status">
        <p>
          Downloading Ruru {status.version}
          {percent === null ? "…" : `: ${percent}%.`} Ruru will restart when it’s done.
        </p>
        <progress
          className="update-progress"
          aria-label={`Downloading Ruru ${status.version}`}
          max={100}
          {...(percent === null ? {} : { value: percent })}
        />
      </section>
    );
  }
  if (status.state === "installing") {
    return (
      <section className="update is-status" role="status">
        <p>Installing Ruru {status.version}. Ruru will restart in a moment.</p>
      </section>
    );
  }
  return (
    <section className="update is-status" role="alert">
      <p>
        Ruru {status.version} could not be installed.{status.automatic ? " Ruru will try again later." : ""}
      </p>
      <p className="update-error">{status.message}</p>
      <div className="update-actions">
        <Button onClick={onClose}>
          OK
        </Button>
      </div>
    </section>
  );
}
