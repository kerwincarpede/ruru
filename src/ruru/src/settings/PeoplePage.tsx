import { useCallback, useEffect, useState } from "react";
import { addDevice, people as readPeople, removePerson, signOutDevice, type Device, type DeviceLink, type People, type Person } from "../app/api";
import { leave as signOut } from "../browser/answers";
import Dialog from "../app/Dialog";
import { ago, clock, dayName } from "../app/times";
import DeviceDialog from "./DeviceDialog";
import PasswordDialog from "./PasswordDialog";
import PersonDialog from "./PersonDialog";
import { message } from "./securityText";

export const PEOPLE_MS = 3000;

interface PeoplePageProps {
  onClose?: () => void;
  remote?: boolean;
  onPeople?: (people: People) => void;
  onSignedOut?: () => void;
}

type Open = { what: "edit"; person: Person | null } | { what: "remove" | "add"; person: Person };

function access({ owner, access }: Person): string {
  if (owner) return "Owner, admin";
  return access === "admin" ? "Admin" : "Incidents only";
}

function until(at: number): string {
  const today = at - Date.now() / 1000 < 24 * 60 * 60;
  return today ? clock(at) : dayName(at);
}

export default function PeoplePage({ onClose, remote = false, onPeople, onSignedOut }: PeoplePageProps) {
  const [Title, Name] = remote ? (["h1", "h2"] as const) : (["h3", "h4"] as const);
  const [found, setFound] = useState<People | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [link, setLink] = useState<{ person: Person; link: DeviceLink } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const show = useCallback(
    (next: People) => {
      setFound(next);
      onPeople?.(next);
    },
    [onPeople],
  );
  const [changes, setChanges] = useState(0);
  const changed = (next: People) => {
    setChanges((now) => now + 1);
    show(next);
  };
  useEffect(() => {
    if (busy) return;
    let current = true;
    const read = async () => {
      try {
        const next = await readPeople();
        if (!current) return;
        show(next);
        setLoadError(null);
      } catch (failure) {
        if (current) setLoadError(message(failure));
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), PEOPLE_MS);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [show, busy, changes]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(message(failure));
    }
    setBusy(false);
  };
  const leave = (device: Device) =>
    act(async () => {
      if (device.current) {
        await signOut();
        onSignedOut?.();
      } else changed(await signOutDevice(device.id));
    });
  const add = async (person: Person, password?: string) => setLink({ person, link: await addDevice(person.id, password) });
  const remove = async (person: Person, password?: string) => changed(await removePerson(person.id, password));
  const close = () => setOpen(null);

  const devices = (person: Person) => (
    <ul className="people-devices" aria-label={`Devices of ${person.name}`}>
      {person.devices.map((device) => (
        <li key={device.id}>
          <span className="report-about">
            <span>
              {device.name}
              {device.current && <span className="people-tag">This browser</span>}
            </span>
            <span className="field-hint">
              Last used {ago(device.lastUsed)}. Signed in until {until(device.until)}.
            </span>
          </span>
          <span className="report-actions">
            <button type="button" aria-label={`Sign out ${device.current ? "this browser" : device.name}`} disabled={busy} onClick={() => void leave(device)}>
              Sign out
            </button>
          </span>
        </li>
      ))}
    </ul>
  );

  const now = link && found?.people.find(({ id }) => id === link.person.id);
  return (
    <div className="settings-body">
      <Title className="settings-title">People</Title>
      <div className="settings-content">
        <p className="field-hint">Who may open Ruru in a browser{found?.alerts !== false && ", and where their alerts go"}. Each device is signed in once and then opens Ruru without a password.</p>
        {found && !found.remote && (
          <p className="security-warning" role="note">
            Turn on Remote access to add devices. People open Ruru through it.
          </p>
        )}
        {found?.people.map((person) => (
          <section key={person.id} className="settings-section people-person" aria-labelledby={`person-${person.id}`}>
            <div className="people-head">
              <Name id={`person-${person.id}`}>{person.name}</Name>
              <span className="field-hint">{access(person)}</span>
            </div>
            {found.alerts && <p className="people-line">{person.gotifyUrl ? `Alerts go to ${person.gotifyUrl}` : "No Gotify server, so no alerts"}</p>}
            {person.gotifyError && (
              <p className="test-failed" role="alert">
                The last message did not arrive. {person.gotifyError}
              </p>
            )}
            {found.remote && (person.devices.length > 0 ? devices(person) : <p className="people-line">No devices yet</p>)}
            <div className="report-actions">
              <button type="button" aria-label={`Edit ${person.name}`} onClick={() => setOpen({ what: "edit", person })}>
                Edit
              </button>
              {found.remote && (
                <button type="button" aria-label={`Add a device for ${person.name}`} disabled={busy} onClick={() => (remote ? setOpen({ what: "add", person }) : void act(() => add(person)))}>
                  Add a device
                </button>
              )}
              {!person.owner && (
                <button type="button" className="report-delete" aria-label={`Remove ${person.name}`} onClick={() => setOpen({ what: "remove", person })}>
                  Remove
                </button>
              )}
            </div>
          </section>
        ))}
        {found && (
          <div className="settings-test people-add">
            <button type="button" onClick={() => setOpen({ what: "edit", person: null })}>
              Add a person
            </button>
          </div>
        )}
        {(error ?? loadError) && (
          <p className="test-failed" role="alert">
            {error ?? loadError}
          </p>
        )}
      </div>
      {!remote && (
        <footer className="dialog-foot">
          <button type="button" onClick={onClose}>
            Close
          </button>
        </footer>
      )}
      {open?.what === "edit" && <PersonDialog person={open.person} alerts={found?.alerts ?? false} remote={remote} onSaved={changed} onClose={close} />}
      {open?.what === "add" && (
        <PasswordDialog title={`Add a device for ${open.person.name}`} action="Continue" onConfirm={(password) => add(open.person, password)} onClose={close}>
          <p>The device can then open Ruru as {open.person.name} without a password.</p>
        </PasswordDialog>
      )}
      {open?.what === "remove" && remote && (
        <PasswordDialog title={`Remove ${open.person.name}?`} action="Remove" onConfirm={(password) => remove(open.person, password)} onClose={close}>
          <p>{REMOVED}</p>
        </PasswordDialog>
      )}
      {open?.what === "remove" && !remote && (
        <Dialog title={`Remove ${open.person.name}?`} className="person-dialog" onClose={close}>
          <div className="person-form">
            <p>{REMOVED}</p>
            <div className="dialog-foot">
              <button type="button" data-autofocus onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => {
                  close();
                  void act(() => remove(open.person));
                }}
              >
                Remove
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {link && <DeviceDialog person={link.person} link={link.link} devices={now?.devices ?? link.person.devices} onClose={() => setLink(null)} />}
    </div>
  );
}

const REMOVED = "Their devices are signed out, their alert links stop working, and messages still waiting for them are dropped.";
