import "../App.css";
import "../settings/settings.css";
import "./browser.css";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { appInfo, DEFAULT_DYNAMIC_WALL, frigateCameras, getSettings, hostControlsStatus, securityAgent, type AppInfo, type HostControlsStatus, type SecurityAgent, type Settings } from "../app/api";
import { connectBrowser, signedInBrowsers, signOut, SignedOut, type SignedInBrowser } from "../app/bridge";
import type { Camera } from "../app/frigate";
import Owl from "../app/Owl";
import { versionLabel } from "../app/updates";
import { PROVIDERS } from "../settings/aiDraft";
import AppearancePage from "../settings/AppearancePage";
import FrigatePage from "../settings/FrigatePage";
import HomeAssistantPage from "../settings/HomeAssistantPage";
import HostControls from "../settings/HostControls";
import RemoteAccessPage from "../settings/RemoteAccessPage";
import SecurityAgentPage from "../settings/SecurityAgentPage";
import UpdatesPage from "../settings/UpdatesPage";
import { wallPlacements } from "../wall/layout";
import { HOME, INCIDENTS, incidentAt, sectionAt, SETTINGS, SETTINGS_PAGES, settingsAddress, settingsPageAt, usePath, WALL, type Section, type SettingsPage } from "./address";
import Browsers from "./Browsers";
import type { Release } from "./health";
import Home from "./Home";
import Incidents from "./Incidents";
import PageLink from "./PageLink";
import SignIn from "./SignIn";
import WallPage from "./WallPage";

/** The wall's size for the Dynamic wall preview; the browser can't know the real one. */
const PREVIEW_SIZE = { width: 1920, height: 1080 };

/** How often the cameras are asked for again while Frigate can't be reached. */
export const CAMERAS_RETRY_MS = 10_000;

/** What the server said when the page at `path` was opened. */
interface Loaded {
  path: string;
  /** Which opening of a page this is, so a save that outlasts its page leaves the next one alone. */
  visit: number;
  /** Goes up with each save, so the page starts again from what was saved. */
  revision: number;
  settings: Settings;
  info: AppInfo;
  browsers: SignedInBrowser[];
  /** The page was just saved. */
  saved: boolean;
}

/** How the services beside the wall are doing, once known, or null where that could not be read. */
interface Services {
  host?: HostControlsStatus | null;
  agent?: SecurityAgent | null;
}

/** The cameras on the Frigate server at `url`, or that it can't be reached. */
type Cameras = { url: string; found: Camera[] | null };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const count = (number: number, one: string) => (number === 1 ? `1 ${one}` : `${number} ${one}s`);

/** The pages this copy of Ruru has. Only the Ubuntu .deb brings the two services. */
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

/** What each page is set to, for the list of them. */
function summary(page: SettingsPage, { settings, info, browsers }: Loaded, cameras: Cameras | null, services: Services): string {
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
      return `${count(browsers.length, "browser")} signed in`;
    case "updates":
      return versionLabel(info, settings.updateChannel);
  }
}

const SECTIONS: { section: Section; title: string; icon: ReactNode }[] = [
  { section: HOME, title: "Home", icon: <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" /> },
  { section: INCIDENTS, title: "Incidents", icon: <path d="M12 3l8 3v6c0 5-3.500 7.500-8 9-4.500-1.500-8-4-8-9V6z" /> },
  {
    section: WALL,
    title: "Wall",
    icon: (
      <>
        <rect x="3" y="4" width="11" height="9" rx="1" />
        <path d="M17 4h4v4h-4zM17 11h4v9h-4zM3 16h11v4H3z" />
      </>
    ),
  },
  {
    section: SETTINGS,
    title: "Settings",
    icon: (
      <>
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="8" cy="17" r="2" />
      </>
    ),
  },
];

/** The app's sections, down the side or along the bottom of a phone, around the open one. */
function Frame({ section, incidents, children }: { section: Section; incidents: boolean; children: ReactNode }) {
  return (
    <div className="browser browser-frame">
      <nav className="browser-nav" aria-label="Ruru">
        <span className="browser-brand" aria-hidden="true">
          Ruru
        </span>
        {SECTIONS.filter((item) => incidents || item.section !== INCIDENTS).map((item) => (
          <PageLink key={item.section} to={item.section} className="browser-section" current={section === item.section ? "true" : undefined}>
            <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              {item.icon}
            </svg>
            {item.title}
          </PageLink>
        ))}
      </nav>
      <main className="browser-main">{children}</main>
    </div>
  );
}

/** Ruru in a browser: every page has an address, and opens once signed in. */
export default function BrowserApp({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const path = usePath();
  const [signedOut, setSignedOut] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [cameras, setCameras] = useState<Cameras | null>(null);
  // Counts the times the cameras alone are asked for again.
  const [look, setLook] = useState(0);
  const visits = useRef(0);
  // Changes saved while a page loads, whose settings may be from before them.
  const missed = useRef<((settings: Settings) => Settings)[]>([]);
  // What Home's last update check found, kept so opening it again asks less.
  // A check on the Updates page may know better, so Home then asks again.
  const [release, setRelease] = useState<Release | null>(null);
  const [services, setServices] = useState<Services>({});
  const url = loaded?.settings.frigateUrl ?? null;

  const leave = useCallback(() => {
    setSignedOut(true);
    setLoaded(null);
    setFailure(null);
  }, []);
  useEffect(() => connectBrowser(leave), [leave]);

  // The settings are read again for each page, since Ruru's own window and
  // Home Assistant change them too. The first answer says whether this
  // browser is signed in.
  useEffect(() => {
    if (signedOut) return;
    let current = true;
    const visit = ++visits.current;
    missed.current = [];
    Promise.all([getSettings(), appInfo(), signedInBrowsers()]).then(
      ([settings, info, browsers]) => {
        if (!current) return;
        setLoaded({ path, visit, revision: 0, settings: missed.current.reduce((now, change) => change(now), settings), info, browsers, saved: false });
        setFailure(null);
      },
      (error: unknown) => {
        if (current && !(error instanceof SignedOut)) setFailure(message(error));
      },
    );
    return () => {
      current = false;
    };
  }, [path, signedOut, attempt]);

  useEffect(() => {
    if (!url) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const answer = (found: Camera[] | null) => {
      if (!current) return;
      setCameras({ url, found });
      if (!found) retry = setTimeout(ask, CAMERAS_RETRY_MS);
    };
    // Without them the Dynamic wall's choices stay hidden.
    const ask = () => void frigateCameras(url).then(answer, () => answer(null));
    ask();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [url, path, attempt, look]);

  // The pages of the services say how they are doing too, so the list follows a change there.
  const showHost = useCallback((host: HostControlsStatus | null) => setServices((now) => ({ ...now, host })), []);
  const showAgent = useCallback((agent: SecurityAgent | null) => setServices((now) => ({ ...now, agent })), []);
  // Apart from the settings, since these ask the system and can take a while.
  // Only the list in Settings shows them.
  const listed = (loaded?.info.securityAgent ?? false) && sectionAt(path) === SETTINGS;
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
    // An incident names itself.
    if (signedOut) document.title = "Sign in · Ruru";
    else if (incident === null) document.title = `${title} · Ruru`;
  }, [title, incident, signedOut]);

  if (signedOut) return <SignIn onSignedIn={() => setSignedOut(false)} />;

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
        <Owl mood="awake" className="browser-owl" />
        <h1>Ruru</h1>
        {failed}
      </main>
    );
  }

  if (incident !== null) {
    return (
      <Frame section={INCIDENTS} incidents>
        <Incidents id={incident} supported={loaded.info.securityAgent} />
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
      <Frame section={section} incidents={loaded.info.securityAgent}>
        {failed}
        {!failed && open && section === HOME && <Home settings={loaded.settings} info={loaded.info} reachable={known !== null} release={release} onRelease={setRelease} />}
        {!failed && open && section === WALL && (
          <WallPage key={loaded.visit} settings={loaded.settings} cameras={known && known.map((camera) => camera.name)} onSettings={update} onRetry={() => setLook((now) => now + 1)} />
        )}
      </Frame>
    );
  }

  // The page starts again from what was saved, unless another has opened since.
  const savedAs = (next: (settings: Settings) => Settings) => change(next, { revision: loaded.revision + 1, saved: true });
  const saved = (settings: Settings) => savedAs(() => settings);
  const signOutHere = async () => {
    try {
      await signOut();
      leave();
    } catch (error) {
      setFailure(message(error));
    }
  };

  const form = () => {
    const { settings, info, browsers } = loaded;
    const layout = url ? settings.layouts[url] : undefined;
    const found = (cameras?.url === url && cameras?.found) || [];
    const onWall = url ? wallPlacements(found.map((camera) => camera.name), layout).map((tile) => tile.camera) : [];
    const objects = [...new Set(found.filter((camera) => onWall.includes(camera.name)).flatMap((camera) => camera.trackedObjects ?? []))].sort();
    // The list has the first page beside it where there is room.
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
              savedAs((now) => now);
            }}
          />
        );
      case "remote-access":
        return (
          <>
            <RemoteAccessPage remote />
            <Browsers browsers={browsers} onChanged={(next) => setLoaded((now) => now && { ...now, browsers: next })} onSignedOut={leave} />
          </>
        );
      case "updates":
        // The new version brings its own page.
        return <UpdatesPage remote info={info} channel={settings.updateChannel} autoUpdate={settings.autoUpdate} onChannelSaved={update} onAutoUpdateSaved={update} onUpdate={() => setRelease(null)} onInstalled={reload} />;
    }
  };

  const Title = page ? "p" : "h1";
  return (
    <Frame section={SETTINGS} incidents={loaded.info.securityAgent}>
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
