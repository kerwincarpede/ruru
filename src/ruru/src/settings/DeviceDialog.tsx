import { useEffect, useState } from "react";
import type { Device, DeviceLink, Person } from "../app/api";
import QrCode from "../app/QrCode";
import { clock } from "../app/times";
import Question from "../ui/Question";
import TextField from "../ui/TextField";
import { Wrong } from "./rows";

interface DeviceDialogProps {
  person: Person;
  link: DeviceLink;
  devices: Device[];
  onClose: () => void;
}

export default function DeviceDialog({ person, link, devices, onClose }: DeviceDialogProps) {
  const [before] = useState(() => devices.map(({ id }) => id));
  const [over, setOver] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setOver(true), Math.max(0, link.until * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [link]);
  const added = devices.find(({ id }) => !before.includes(id));
  const usable = !added && !over;
  const copy = () => {
    const copying = navigator.clipboard?.writeText(link.link) ?? Promise.reject(new Error());
    copying.then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <Question
      title={`Add a device for ${person.name}`}
      about={usable && `Scan this with the device’s camera, or open the link on it. It works once, until ${clock(link.until)}. Whoever opens it is signed in as ${person.name}.`}
      yes={usable ? (copied ? "Copied" : copied === false ? "Select the link to copy it" : "Copy link") : undefined}
      no={added ? "Done" : "Close"}
      onYes={copy}
      onNo={onClose}
    >
      <div className="settings-ask">
        <div aria-live="polite">
          {added && (
            <p className="settings-well">
              {added.name} is signed in as {person.name}.
            </p>
          )}
          {!added && over && <Wrong>This code has expired. Close this and add the device again.</Wrong>}
        </div>
        {usable && (
          <>
            <QrCode text={link.link} label={`QR code that signs a device in as ${person.name}`} />
            <TextField id="device-link" label="Link" readOnly value={link.link} onChange={() => {}} onFocus={(event) => event.target.select()} />
          </>
        )}
      </div>
    </Question>
  );
}
