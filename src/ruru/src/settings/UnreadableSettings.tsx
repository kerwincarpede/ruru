import { useState } from "react";
import { startOverSettings, type Settings } from "../app/api";
import Owl from "../app/Owl";
import Button from "../ui/Button";
import Question from "../ui/Question";
import { message } from "./securityText";

export default function UnreadableSettings({ why, onSettings }: { why: string; onSettings: (settings: Settings) => void }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startOver = async () => {
    setAsking(false);
    setError(null);
    try {
      onSettings(await startOverSettings());
    } catch (failure) {
      setError(message(failure));
    }
  };
  return (
    <section className="window-start">
      <Owl mood="puzzled" className="on-wall" />
      <div role="alert">
        <h1>Ruru can’t read its settings</h1>
        <p className="window-why">{why}</p>
      </div>
      <p>The file is still as it was. Quit Ruru, correct the file or put back a good copy, then start Ruru again. If a newer Ruru saved it, install that version.</p>
      <Button onClick={() => setAsking(true)}>Start with new settings</Button>
      {error && (
        <p className="window-why" role="alert">
          {error}
        </p>
      )}
      {asking && (
        <Question
          danger
          title="Start with new settings?"
          about="You set up Ruru again, from the Frigate address on. The old file stays in the same folder, with a name that starts with settings-old. People and the security agent keep their own settings."
          yes="Start with new settings"
          onYes={() => void startOver()}
          onNo={() => setAsking(false)}
        />
      )}
    </section>
  );
}
