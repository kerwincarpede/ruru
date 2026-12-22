import { useEffect, useState } from "react";
import type { Device, DeviceLink, Person } from "../app/api";
import Dialog from "../app/Dialog";
import QrCode from "../app/QrCode";
import { clock } from "../app/times";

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
  const copy = () => {
    const copying = navigator.clipboard?.writeText(link.link) ?? Promise.reject(new Error());
    copying.then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <Dialog title={`Add a device for ${person.name}`} className="person-dialog" onClose={onClose}>
      <div className="person-form">
        <div aria-live="polite">
          {added && (
            <p className="test-ok">
              {added.name} is signed in as {person.name}.
            </p>
          )}
          {!added && over && <p className="test-failed">This code has expired. Close this and add the device again.</p>}
        </div>
        {!added && !over && (
          <>
            <p>
              Scan this with the device’s camera, or open the link on it. It works once, until {clock(link.until)}. Whoever opens it is signed in as {person.name}.
            </p>
            <QrCode text={link.link} label={`QR code that signs a device in as ${person.name}`} />
            <div className="field">
              <label className="field-label" htmlFor="device-link">
                Link
              </label>
              <input id="device-link" type="text" readOnly value={link.link} onFocus={(event) => event.target.select()} />
            </div>
          </>
        )}
        <div className="dialog-foot">
          {!added && !over && (
            <button type="button" onClick={copy}>
              {copied ? "Copied" : copied === false ? "Select the link to copy it" : "Copy link"}
            </button>
          )}
          <button type="button" data-autofocus onClick={onClose}>
            {added ? "Done" : "Close"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
