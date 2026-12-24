import "./update.css";
import { useState } from "react";
import type { AvailableUpdate } from "./updates";
import Button from "../ui/Button";

interface Props {
  update: AvailableUpdate;
  onClose: () => void;
}

export default function UpdatePrompt({ update, onClose }: Props) {
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);

  const install = async () => {
    setInstalling(true);
    setFailed(false);
    try {
      await update.install();
      onClose();
    } catch {
      setInstalling(false);
      setFailed(true);
    }
  };

  return (
    <section className="update" role="dialog" aria-labelledby="update-prompt-text">
      <p id="update-prompt-text">Ruru {update.version} is ready. Install and restart?</p>
      {failed && (
        <p className="update-error" role="alert">
          The update could not be installed. Try again later.
        </p>
      )}
      <div className="update-actions">
        <Button onClick={onClose} disabled={installing}>
          Not now
        </Button>
        <Button kind="main" onClick={install} disabled={installing}>
          {installing ? "Installing…" : "Install and restart"}
        </Button>
      </div>
    </section>
  );
}
