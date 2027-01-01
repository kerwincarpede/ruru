import { useCallback, useEffect, useRef, useState } from "react";
import { appInfo, frigateCameras, getSettings, hostControlsStatus, people as readPeople, securityAgent, type AppInfo, type HostControlsStatus, type People, type SecurityAgent, type Settings } from "../app/api";
import { SignedOut } from "../app/bridge";
import type { Camera } from "../app/frigate";
import { poll } from "../settings/poll";
import { message } from "../settings/securityText";
import type { Page } from "./address";
import type { Visit } from "./history";
import type { Failure } from "./Lone";

export const CAMERAS_RETRY_MS = 10_000;
export const SETTINGS_MS = 3000;

type Change = (settings: Settings) => Settings;

export interface Services {
  host?: HostControlsStatus | null;
  agent?: SecurityAgent | null;
  people?: People | null;
}

export interface Loaded {
  read: number;
  revision: number;
  settings: Settings;
  info: AppInfo;
  saved: boolean;
}

export interface Admin {
  loaded: Loaded | null;
  fresh: boolean;
  opened: number;
  failure: Failure | null;
  cameras: Camera[] | null | undefined;
  services: Services;
  retry: () => void;
  again: () => void;
  lookAgain: () => void;
  fail: (failure: unknown) => void;
  change: (next: Change) => void;
  save: (next: Change) => void;
  told: (service: Services) => void;
  markSaved: (saved: boolean) => void;
}

const NEEDS_SETTINGS: Page[] = ["home", "wall"];

export function useAdmin({ page, over, path }: Visit): Admin {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [cameras, setCameras] = useState<{ url: string; found: Camera[] | null } | null>(null);
  const [look, setLook] = useState(0);
  const [services, setServices] = useState<Services>({});
  const missed = useRef<Change[]>([]);
  const changes = useRef(0);
  const open = over?.kind === "settings" ? path : null;
  const [asked, setAsked] = useState({ page, open, read: 1, opened: 1 });
  if (asked.page !== page || asked.open !== open) {
    const opens = asked.page !== page;
    const read = (open !== null && open !== asked.open) || (opens && NEEDS_SETTINGS.includes(page)) ? asked.read + 1 : asked.read;
    setAsked({ page, open, read, opened: opens ? read : asked.opened });
    if (read !== asked.read) setFailure(null);
  }
  const { read } = asked;
  const url = loaded?.settings.frigateUrl ?? null;
  const known = loaded?.read;

  useEffect(() => {
    let current = true;
    missed.current = [];
    Promise.all([getSettings(), appInfo()]).then(
      ([settings, info]) => {
        if (!current) return;
        setLoaded({ read, revision: 0, settings: missed.current.reduce((now, next) => next(now), settings), info, saved: false });
        setFailure(null);
      },
      (error: unknown) => {
        if (current && !(error instanceof SignedOut)) setFailure({ why: message(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [read]);

  const settingsShown = open !== null && known === read;
  useEffect(() => {
    if (!settingsShown) return;
    return poll(
      async () => ({ at: changes.current, settings: await getSettings() }),
      SETTINGS_MS,
      ({ at, settings }) => {
        if (at !== changes.current) return;
        setLoaded((now) => (now && JSON.stringify(now.settings) !== JSON.stringify(settings) ? { ...now, settings } : now));
      },
      () => {},
    );
  }, [settingsShown]);

  useEffect(() => {
    if (!url) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const answer = (found: Camera[] | null) => {
      if (!current) return;
      setCameras({ url, found });
      if (!found) retry = setTimeout(ask, CAMERAS_RETRY_MS);
    };
    const ask = () => void frigateCameras(url).then(answer, () => answer(null));
    ask();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [url, known, look]);

  const again = useCallback(() => setAsked((now) => ({ ...now, read: now.read + 1, opened: now.opened === now.read ? now.read + 1 : now.opened })), []);
  const told = useCallback((service: Services) => setServices((now) => ({ ...now, ...service })), []);
  const listed = open !== null && loaded !== null;
  const agent = listed && loaded.info.securityAgent;
  useEffect(() => {
    if (!listed) return;
    let current = true;
    const tell = (service: Services) => {
      if (current) told(service);
    };
    readPeople().then(
      (people) => tell({ people }),
      () => tell({ people: null }),
    );
    if (agent) {
      hostControlsStatus().then(
        (host) => tell({ host }),
        () => tell({ host: null }),
      );
      securityAgent().then(
        (now) => tell({ agent: now }),
        () => tell({ agent: null }),
      );
    }
    return () => {
      current = false;
    };
  }, [listed, agent, open, told]);

  const changed = (next: Change, done?: (now: Loaded) => Partial<Loaded>) => {
    changes.current += 1;
    missed.current.push(next);
    setLoaded((now) => now && { ...now, settings: next(now.settings), ...(now.read === known ? done?.(now) : undefined) });
  };

  return {
    loaded,
    fresh: known === read,
    opened: asked.opened,
    failure,
    cameras: url && cameras?.url === url ? cameras.found : undefined,
    services,
    retry: () => {
      setFailure(null);
      again();
    },
    again,
    lookAgain: () => setLook((now) => now + 1),
    fail: (error) => setFailure({ why: message(error) }),
    change: (next) => changed(next),
    save: (next) => changed(next, ({ revision }) => ({ revision: revision + 1, saved: true })),
    told,
    markSaved: (saved) => setLoaded((now) => (now && now.read === known && now.saved !== saved ? { ...now, saved } : now)),
  };
}
