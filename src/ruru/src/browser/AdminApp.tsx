import { useCallback, useEffect, useRef, useState } from "react";
import { appInfo, DEFAULT_DYNAMIC_WALL, frigateCameras, getSettings, hostControlsStatus, people as readPeople, securityAgent, type AppInfo, type HostControlsStatus, type People, type SecurityAgent, type Settings } from "../app/api";
import { SignedOut } from "../app/bridge";
import type { Camera } from "../app/frigate";
import Owl from "../app/Owl";
import { versionLabel } from "../app/updates";
import { PROVIDERS } from "../settings/aiDraft";
import AppearancePage from "../settings/AppearancePage";
import FrigatePage from "../settings/FrigatePage";
import HomeAssistantPage from "../settings/HomeAssistantPage";
import HostControls from "../settings/HostControls";
import PeoplePage from "../settings/PeoplePage";
import RemoteAccessPage from "../settings/RemoteAccessPage";
import SecurityAgentPage from "../settings/SecurityAgentPage";
import UpdatesPage from "../settings/UpdatesPage";
import { wallPlacements } from "../wall/layout";
import { HOME, INCIDENTS, incidentAt, sectionAt, SETTINGS, SETTINGS_PAGES, settingsAddress, settingsPageAt, usePath, WALL, type SettingsPage } from "./address";
import { leave } from "./answers";
import Frame from "./Frame";
import type { Release } from "./health";
import Home from "./Home";
import Incidents from "./Incidents";
import PageLink from "./PageLink";
import { SECTIONS } from "./sections";
import WallPage from "./WallPage";

const PREVIEW_SIZE = { width: 1920, height: 1080 };

export const CAMERAS_RETRY_MS = 10_000;

interface Loaded {
  path: string;
  visit: number;
  revision: number;
  settings: Settings;
  info: AppInfo;
  saved: boolean;
}

interface Services {
  host?: HostControlsStatus | null;
  agent?: SecurityAgent | null;
  people?: People | null;
}

type Cameras = { url: string; found: Camera[] | null };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const count = (number: number, one: string, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;

const offered = (info: AppInfo) => SETTINGS_PAGES.filter(({ page }) => info.securityAgent || (page !== "host-controls" && page !== "security-agent"));

function hostSummary(host?: HostControlsStatus | null): string {
  if (host === undefined) return "Checking…";
  if (!host) return "Can’t be checked";
  if (!host.enabled) return "Off";
  if (!host.rebootEnabled) return "On";
  return host.rebootAvailable ? "On, reboot approved" : "On, reboot not approved";
}

function agentSummary(agent?: SecurityAgent | null): string {
  if (agent === undefined) return "Checking…";
  if (!agent) return "Can’t be checked";
  if (!agent.enabled) return "Off";
  const ai = PROVIDERS.find(({ value }) => value === agent.aiProvider);
  return ai && ai.value !== "none" ? `On, ${ai.name}` : "On";
}

function peopleSummary(people?: People | null): string {
  if (people === undefined) return "Checking…";
  return people ? count(people.people.length, "person", "people") : "Can’t be checked";
}

function summary(page: SettingsPage, { settings, info }: Loaded, cameras: Cameras | null, services: Services): string {
  switch (page) {
    case "host-controls":
      return hostSummary(services.host);
    case "security-agent":
      return agentSummary(services.agent);
    case "frigate":
      if (!settings.frigateUrl) return "Not set up";
      if (cameras?.url !== settings.frigateUrl) return "Connecting…";
      return cameras.found ? `Connected, ${count(cameras.found.length, "camera")}` : "Can’t connect";
    case "home-assistant":
      return settings.mqtt.enabled ? "On" : "Off";
    case "appearance":
      return settings.wall.dynamicWall ? "Dynamic wall on" : "Dynamic wall off";
    case "remote-access":
      return "On";
    case "people":
      return peopleSummary(services.people);
    case "updates":
      return versionLabel(info, settings.updateChannel);
  }
}

export default function AdminApp({ reload, onSignedOut }: { reload: () => void; onSignedOut: () => void }) {
  const path = usePath();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [cameras, setCameras] = useState<Cameras | null>(null);
  const [look, setLook] = useState(0);
  const visits = useRef(0);
  const missed = useRef<((settings: Settings) => Settings)[]>([]);
  const [release, setRelease] = useState<Release | null>(null);
  const [services, setServices] = useState<Services>({});
  const url = loaded?.settings.frigateUrl ?? null;

  useEffect(() => {
    let current = true;
    const visit = ++visits.current;
    missed.current = [];
    Promise.all([getSettings(), appInfo()]).then(
      ([settings, info]) => {
        if (!current) return;
        setLoaded({ path, visit, revision: 0, settings: missed.current.reduce((now, change) => change(now), settings), info, saved: false });
        setFailure(null);
      },
      (error: unknown) => {
        if (current && !(error instanceof SignedOut)) setFailure(message(error));
      },
    );
    return () => {
      current = false;
    };
  }, [path, attempt]);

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
  }, [url, path, attempt, look]);

  const showHost = useCallback((host: HostControlsStatus | null) => setServices((now) => ({ ...now, host })), []);
  const showAgent = useCallback((agent: SecurityAgent | null) => setServices((now) => ({ ...now, agent })), []);
  const showPeople = useCallback((people: People | null) => setServices((now) => ({ ...now, people })), []);
  const inSettings = loaded !== null && sectionAt(path) === SETTINGS;
  const listed = inSettings && loaded.info.securityAgent;
  useEffect(() => {
    if (!inSettings) return;
    let current = true;
    readPeople()
      .catch(() => null)
      .then((people) => current && showPeople(people));
    return () => {
      current = false;
    };
  }, [inSettings, path, showPeople]);
  useEffect(() => {
    if (!listed) return;
    let current = true;
    hostControlsStatus()
      .catch(() => null)
      .then((host) => current && showHost(host));
    securityAgent()
      .catch(() => null)
      .then((agent) => current && showAgent(agent));
    return () => {
      current = false;
    };
  }, [listed, path, showHost, showAgent]);

  const page = settingsPageAt(path);
  const incident = incidentAt(path);
  const section = sectionAt(path);
  const title = SETTINGS_PAGES.find((item) => item.page === page)?.title ?? SECTIONS.find((item) => item.section === section)?.title;
  useEffect(() => {
    if (incident === null) document.title = `${title} · Ruru`;
  }, [title, incident]);

  const failed = failure !== null && (
    <div className="browser-problem">
      <p className="test-failed" role="alert">
        {failure}
      </p>
      <button
        type="button"
        className="browser-button is-primary"
        onClick={() => {
          setFailure(null);
          setAttempt((now) => now + 1);
        }}
      >
        Try again
      </button>
    </div>
  );
  if (!loaded) {
    return (
      <main className="browser browser-alone">
        <Owl mood={failed ? "puzzled" : "searching"} className="browser-owl" />
        <h1>Ruru</h1>
        {failed}
      </main>
    );
  }

  const { securityAgent: hasAgent } = loaded.info;
  const sections = SECTIONS.map((item) => item.section).filter((item) => hasAgent || item !== INCIDENTS || incident !== null);
  if (incident !== null) {
    return (
      <Frame section={INCIDENTS} sections={sections} agent={hasAgent} one={incident !== ""}>
        <Incidents id={incident} supported={hasAgent} />
      </Frame>
    );
  }

  const change = (next: (settings: Settings) => Settings, done?: Partial<Loaded>) => {
    missed.current.push(next);
    setLoaded((now) => now && { ...now, settings: next(now.settings), ...(now.visit === loaded.visit ? done : undefined) });
  };
  const update = (settings: Settings) => change(() => settings);

  const known = url && cameras?.url === url ? cameras.found : undefined;
  if (section === HOME || section === WALL) {
    const open = loaded.path === path;
    return (
      <Frame section={section} sections={sections} agent={hasAgent}>
        {failed}
        {!failed && open && section === HOME && <Home settings={loaded.settings} info={loaded.info} reachable={known !== null} release={release} onRelease={setRelease} />}
        {!failed && open && section === WALL && (
          <WallPage key={loaded.visit} settings={loaded.settings} cameras={known && known.map((camera) => camera.name)} onSettings={update} onRetry={() => setLook((now) => now + 1)} />
        )}
      </Frame>
    );
  }

  const savedAs = (next: (settings: Settings) => Settings) => change(next, { revision: loaded.revision + 1, saved: true });
  const saved = (settings: Settings) => savedAs(() => settings);
  const signOutHere = async () => {
    try {
      await leave();
      onSignedOut();
    } catch (error) {
      setFailure(message(error));
    }
  };

  const form = () => {
    const { settings, info } = loaded;
    const layout = url ? settings.layouts[url] : undefined;
    const found = (cameras?.url === url && cameras?.found) || [];
    const onWall = url ? wallPlacements(found.map((camera) => camera.name), layout).map((tile) => tile.camera) : [];
    const objects = [...new Set(found.filter((camera) => onWall.includes(camera.name)).flatMap((camera) => camera.trackedObjects ?? []))].sort();
    switch (page ?? "frigate") {
      case "frigate":
        return <FrigatePage remote url={settings.frigateUrl} onSaved={saved} />;
      case "home-assistant":
        return <HomeAssistantPage remote mqtt={settings.mqtt} onSaved={saved} />;
      case "appearance":
        return (
          <AppearancePage
            remote
            wall={settings.wall}
            mqttEnabled={settings.mqtt.enabled}
            server={url}
            dynamic={(url ? settings.dynamicWalls[url] : undefined) ?? DEFAULT_DYNAMIC_WALL}
            cameras={onWall}
            objects={objects}
            layout={layout}
            wallSize={PREVIEW_SIZE}
            onSaved={(wall) => savedAs((now) => ({ ...now, wall }))}
            onDynamicSaved={saved}
          />
        );
      case "host-controls":
        return <HostControls remote mqttEnabled={settings.mqtt.enabled} onStatus={showHost} />;
      case "security-agent":
        return (
          <SecurityAgentPage
            remote
            cameras={found.map((camera) => camera.name)}
            onStatus={showAgent}
            onSaved={(next) => {
              showAgent(next);
              change((now) => now, { saved: true });
            }}
          />
        );
      case "remote-access":
        return <RemoteAccessPage remote />;
      case "people":
        return <PeoplePage remote onPeople={showPeople} onSignedOut={onSignedOut} />;
      case "updates":
        return <UpdatesPage remote info={info} channel={settings.updateChannel} autoUpdate={settings.autoUpdate} onChannelSaved={update} onAutoUpdateSaved={update} onUpdate={() => setRelease(null)} onInstalled={reload} />;
    }
  };

  const Title = page ? "p" : "h1";
  return (
    <Frame section={SETTINGS} sections={sections} agent={hasAgent}>
      <div className={`browser-settings${page ? " is-open" : ""}${failed ? " has-problem" : ""}`}>
        <div className="browser-pages">
          <Title className="browser-pages-title">Settings</Title>
          <nav aria-label="Settings pages">
            {offered(loaded.info).map((item) => (
              <PageLink key={item.page} to={settingsAddress(item.page)} className={`browser-page${!page && item.page === "frigate" ? " is-beside" : ""}`} current={page === item.page ? "page" : undefined}>
                <span>{item.title}</span>
                <small>{summary(item.page, loaded, cameras, services)}</small>
              </PageLink>
            ))}
          </nav>
          <button type="button" className="browser-button browser-out" onClick={() => void signOutHere()}>
            Sign out
          </button>
        </div>
        <div className="browser-detail" onChange={() => setLoaded((now) => (now?.saved ? { ...now, saved: false } : now))}>
          <PageLink to={SETTINGS} className="browser-back">
            <span aria-hidden="true">‹ </span>Settings
          </PageLink>
          {failed}
          {!failed && loaded.path === path && <div key={`${loaded.visit} ${loaded.revision}`}>{form()}</div>}
          <p className="browser-saved" role="status">
            {loaded.path === path && loaded.saved && "Saved. Ruru is using the new settings."}
          </p>
        </div>
      </div>
    </Frame>
  );
}
