import { useCallback, useEffect, useRef, useState } from "react";
import { addDevice, people as readPeople, removePerson, signOutDevice, type Device, type DeviceLink, type People, type Person } from "../app/api";
import { leave as signOut } from "../browser/answers";
import { ago, clock, dayName } from "../app/times";
import Button from "../ui/Button";
import Question from "../ui/Question";
import DeviceDialog from "./DeviceDialog";
import Fold from "./Fold";
import PasswordDialog from "./PasswordDialog";
import PersonDialog from "./PersonDialog";
import { Group, Note, Wrong } from "./rows";
import { message } from "./securityText";
import { poll } from "./poll";

export const PEOPLE_MS = 3000;

interface PeoplePageProps {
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

export default function PeoplePage({ remote = false, onPeople, onSignedOut }: PeoplePageProps) {
  const [found, setFound] = useState<People | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [shown, setShown] = useState<string | null>();
  const [link, setLink] = useState<{ person: Person; link: DeviceLink } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const peopleCallback = useRef(onPeople);
  useEffect(() => {
    peopleCallback.current = onPeople;
  });
  const show = useCallback((next: People) => {
    setFound(next);
    peopleCallback.current?.(next);
  }, []);
  const [changes, setChanges] = useState(0);
  const changed = (next: People) => {
    setChanges((now) => now + 1);
    show(next);
  };
  useEffect(() => {
    if (busy) return;
    return poll(
      readPeople,
      PEOPLE_MS,
      (next) => {
        show(next);
        setLoadError(null);
      },
      (failure) => setLoadError(message(failure)),
    );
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
    <ul className="settings-devices" aria-label={`Devices of ${person.name}`}>
      {person.devices.map((device) => (
        <li key={device.id}>
          <span className="settings-row-about">
            <b>
              {device.name}
              {device.current && <span className="settings-tag">This browser</span>}
            </b>
            <span>
              Last used {ago(device.lastUsed)}. Signed in until {until(device.until)}.
            </span>
          </span>
          <Button aria-label={`Sign out ${device.current ? "this browser" : device.name}`} disabled={busy} onClick={() => void leave(device)}>
            Sign out
          </Button>
        </li>
      ))}
    </ul>
  );

  const everyone = found?.people ?? [];
  const only = everyone.length === 1 ? everyone[0].id : null;
  const opened = shown === undefined ? only : shown;
  const summary = (person: Person) => {
    const gets = found?.alerts && !found.problem && (person.gotifyUrl ? "gets alerts" : "no alerts");
    const signedIn = found?.remote && (person.devices.length === 0 ? "no devices" : person.devices.length === 1 ? "1 device" : `${person.devices.length} devices`);
    return [access(person), gets, signedIn].filter(Boolean).join(", ");
  };
  const removing = open?.what === "remove" ? open.person : null;
  const adding = open?.what === "add" ? open.person : null;
  const now = link && everyone.find(({ id }) => id === link.person.id);
  return (
    <div className="settings-pane">
      <div className="settings-groups">
        {found && !found.remote && <Note warning>Turn on Remote access to add devices. People open Ruru through it.</Note>}
        {found?.problem && (
          <Wrong>
            {found.problem}. {found.alerts && "Alerts wait until this is put right. "}Quit Ruru, correct the file or put back a good copy, then start Ruru again.
          </Wrong>
        )}
        {(error ?? loadError) && <Wrong>{error ?? loadError}</Wrong>}
        {!found && !loadError && <Note>Loading…</Note>}
        {found && (
          <Group about={`Who may open Ruru in a browser${found.alerts ? ", and where their alerts go" : ""}. Each device is signed in once and then opens Ruru without a password.`}>
            {everyone.map((person) => (
              <Fold
                key={person.id}
                id={`person-${person.id}`}
                title={person.name}
                face={[...person.name.trim()][0]?.toUpperCase() ?? "?"}
                now={summary(person)}
                open={opened === person.id}
                notice={person.gotifyError && <Wrong>The last message did not arrive. {person.gotifyError}</Wrong>}
                onToggle={() => setShown(opened === person.id ? null : person.id)}
              >
                {found.alerts && !found.problem && <p className="settings-person-line">{person.gotifyUrl ? `Alerts go to ${person.gotifyUrl}` : "No Gotify server, so no alerts"}</p>}
                {found.remote && (person.devices.length > 0 ? devices(person) : <p className="settings-person-line">No devices yet</p>)}
                <div className="settings-actions">
                  <Button aria-label={`Edit ${person.name}`} onClick={() => setOpen({ what: "edit", person })}>
                    Edit
                  </Button>
                  {found.remote && (
                    <Button aria-label={`Add a device for ${person.name}`} disabled={busy} onClick={() => (remote ? setOpen({ what: "add", person }) : void act(() => add(person)))}>
                      Add a device
                    </Button>
                  )}
                  {!person.owner && (
                    <Button kind="flat" className="settings-remove" aria-label={`Remove ${person.name}`} onClick={() => setOpen({ what: "remove", person })}>
                      Remove
                    </Button>
                  )}
                </div>
              </Fold>
            ))}
          </Group>
        )}
        {found && (
          <div className="settings-group">
            <Button icon="plus" onClick={() => setOpen({ what: "edit", person: null })}>
              Add a person
            </Button>
          </div>
        )}
      </div>
      {open?.what === "edit" && <PersonDialog person={everyone.find(({ id }) => id === open.person?.id) ?? open.person} alerts={found?.alerts ?? false} remote={remote} onSaved={changed} onClose={close} />}
      {adding && (
        <PasswordDialog title={`Add a device for ${adding.name}`} action="Continue" onConfirm={(password) => add(adding, password)} onClose={close}>
          The device can then open Ruru as {adding.name} without a password.
        </PasswordDialog>
      )}
      {removing && remote && (
        <PasswordDialog danger title={`Remove ${removing.name}?`} action="Remove" onConfirm={(password) => remove(removing, password)} onClose={close}>
          {REMOVED}
        </PasswordDialog>
      )}
      {removing && !remote && (
        <Question
          danger
          title={`Remove ${removing.name}?`}
          about={REMOVED}
          yes="Remove"
          disabled={busy}
          onYes={() => {
            close();
            void act(() => remove(removing));
          }}
          onNo={close}
        />
      )}
      {link && <DeviceDialog person={link.person} link={link.link} devices={now?.devices ?? link.person.devices} onClose={() => setLink(null)} />}
    </div>
  );
}

const REMOVED = "Their devices are signed out, their alert links stop working, and messages still waiting for them are dropped.";
