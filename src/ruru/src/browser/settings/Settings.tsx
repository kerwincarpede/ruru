import "./settings.css";
import { useEffect, useRef } from "react";
import { DEFAULT_DYNAMIC_WALL } from "../../app/api";
import type { Camera } from "../../app/frigate";
import { versionLabel } from "../../app/updates";
import { PROVIDERS } from "../../settings/aiDraft";
import AppearancePage from "../../settings/AppearancePage";
import FrigatePage from "../../settings/FrigatePage";
import HomeAssistantPage from "../../settings/HomeAssistantPage";
import HostControls from "../../settings/HostControls";
import PeoplePage from "../../settings/PeoplePage";
import RemoteAccessPage from "../../settings/RemoteAccessPage";
import SecurityAgentPage from "../../settings/SecurityAgentPage";
import UpdatesPage from "../../settings/UpdatesPage";
import Button, { IconButton } from "../../ui/Button";
import Icon, { type IconName } from "../../ui/Icon";
import { Loading } from "../../ui/State";
import { useModal } from "../../ui/useModal";
import { wallPlacements } from "../../wall/layout";
import { SETTINGS, SETTINGS_PAGES, settingsAddress, type SettingsPage } from "../address";
import { useLayout } from "../layout";
import PageLink from "../PageLink";
import { useTitle } from "../title";
import type { Admin, Loaded, Services } from "../useAdmin";

const PREVIEW_SIZE = { width: 1920, height: 1080 };

const ICONS: Record<SettingsPage, IconName> = {
  frigate: "camera",
  "home-assistant": "home",
  "host-controls": "monitor",
  "security-agent": "shield-check",
  appearance: "wall",
  people: "users",
  "remote-access": "plug",
  updates: "download",
};

const count = (number: number, one: string, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;

function agentSummary({ agent }: Services): string {
  if (agent === undefined) return "Checking…";
  if (!agent) return "Can’t be checked";
  if (!agent.enabled) return "Off";
  const ai = PROVIDERS.find(({ value }) => value === agent.aiProvider);
  return ai && ai.value !== "none" ? `On, ${ai.name}` : "On";
}

function hostSummary({ host }: Services): string {
  if (host === undefined) return "Checking…";
  if (!host) return "Can’t be checked";
  if (!host.enabled) return "Off";
  if (!host.rebootEnabled) return "On";
  return host.rebootAvailable ? "On, reboot approved" : "On, reboot not approved";
}

function summary(page: SettingsPage, { settings, info }: Loaded, cameras: Camera[] | null | undefined, services: Services): string {
  switch (page) {
    case "host-controls":
      return hostSummary(services);
    case "security-agent":
      return agentSummary(services);
    case "frigate":
      if (!settings.frigateUrl) return "Not set up";
      if (cameras === undefined) return "Connecting…";
      return cameras ? `Connected, ${count(cameras.length, "camera")}` : "Can’t connect";
    case "home-assistant":
      return settings.mqtt.enabled ? "On" : "Off";
    case "appearance":
      return settings.wall.dynamicWall ? "Dynamic wall on" : "Dynamic wall off";
    case "remote-access":
      return "On";
    case "people":
      if (services.people === undefined) return "Checking…";
      return services.people ? count(services.people.people.length, "person", "people") : "Can’t be checked";
    case "updates":
      return versionLabel(info, settings.updateChannel);
  }
}

export interface SettingsProps {
  page: SettingsPage | null;
  admin: Admin;
  onClose: () => void;
  onSignOut: () => void;
  onSignedOut: () => void;
  onUpdated: () => void;
  onInstalled: () => void;
}

function Form({ page, loaded, admin, onSignedOut, onUpdated, onInstalled }: Pick<SettingsProps, "admin" | "onSignedOut" | "onUpdated" | "onInstalled"> & { page: SettingsPage; loaded: Loaded }) {
  const { settings, info } = loaded;
  const { change, save } = admin;
  const url = settings.frigateUrl;
  const layout = url ? settings.layouts[url] : undefined;
  const found = admin.cameras ?? [];
  const onWall = url ? wallPlacements(found.map((camera) => camera.name), layout).map((tile) => tile.camera) : [];
  const objects = [...new Set(found.filter((camera) => onWall.includes(camera.name)).flatMap((camera) => camera.trackedObjects ?? []))].sort();
  switch (page) {
    case "frigate":
      return <FrigatePage remote url={url} onSaved={(next) => save(() => next)} />;
    case "home-assistant":
      return <HomeAssistantPage remote mqtt={settings.mqtt} onSaved={(next) => save(() => next)} />;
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
          onSaved={(wall) => save((now) => ({ ...now, wall }))}
          onDynamicSaved={(next) => save(() => next)}
        />
      );
    case "host-controls":
      return <HostControls remote mqttEnabled={settings.mqtt.enabled} onStatus={(host) => admin.told({ host })} />;
    case "security-agent":
      return (
        <SecurityAgentPage
          remote
          cameras={found.map((camera) => camera.name)}
          onStatus={(agent) => admin.told({ agent })}
          onSaved={(agent) => {
            admin.told({ agent });
            admin.markSaved(true);
          }}
        />
      );
    case "remote-access":
      return <RemoteAccessPage remote />;
    case "people":
      return <PeoplePage remote onPeople={(people) => admin.told({ people })} onSignedOut={onSignedOut} />;
    case "updates":
      return (
        <UpdatesPage
          remote
          info={info}
          channel={settings.updateChannel}
          autoUpdate={settings.autoUpdate}
          onChannelSaved={(next) => change(() => next)}
          onAutoUpdateSaved={(next) => change(() => next)}
          onUpdate={onUpdated}
          onInstalled={onInstalled}
        />
      );
  }
}

export default function Settings({ page, admin, onClose, onSignOut, ...rest }: SettingsProps) {
  const { layout } = useLayout();
  const phone = layout === "phone";
  const shown = page ?? (phone ? null : "frigate");
  const box = useModal<HTMLDivElement>(onClose);
  const scroll = useRef<HTMLDivElement>(null);
  const { loaded, failure } = admin;
  const title = SETTINGS_PAGES.find((item) => item.page === shown)?.title;
  useTitle(SETTINGS_PAGES.find((item) => item.page === page)?.title ?? "Settings", true);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [shown]);
  const ready = admin.fresh;
  return (
    <div
      className="scrim settings-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={box} className={`settings-box${page ? " is-open" : ""}`} role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1}>
        <div className="settings-list">
          <header>
            <h2>Settings</h2>
            <IconButton icon="close" label="Close settings" kind="flat" className="settings-shut-list" onClick={onClose} />
          </header>
          <nav aria-label="Settings pages">
            {loaded &&
              SETTINGS_PAGES.filter((item) => loaded.info.securityAgent || (item.page !== "host-controls" && item.page !== "security-agent")).map((item) => (
                <PageLink key={item.page} instead={!phone} to={settingsAddress(item.page)} className={`settings-link${!page && shown === item.page ? " is-beside" : ""}`} current={page === item.page ? "page" : undefined}>
                  <Icon name={ICONS[item.page]} />
                  <span>
                    {item.title}
                    <small>{summary(item.page, loaded, admin.cameras, admin.services)}</small>
                  </span>
                  <Icon name="chevron-right" />
                </PageLink>
              ))}
          </nav>
          <Button kind="flat" className="settings-out" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
        <div className="settings-page" onChange={() => admin.markSaved(false)}>
          <header>
            <PageLink instead to={SETTINGS} className="settings-back" label="Settings">
              <Icon name="chevron-left" />
              Settings
            </PageLink>
            <h2>{title}</h2>
            <IconButton icon="close" label="Close settings" kind="flat" className="settings-shut" onClick={onClose} />
          </header>
          <div ref={scroll} className="settings-scroll browser">
            {failure !== null && (
              <div className="browser-problem">
                <p className="test-failed" role="alert">
                  {failure}
                </p>
                <Button kind="main" onClick={admin.retry}>
                  Try again
                </Button>
              </div>
            )}
            {failure === null && !ready && <Loading />}
            {failure === null && ready && loaded && shown && (
              <div key={`${loaded.read} ${loaded.revision}`}>
                <Form page={shown} loaded={loaded} admin={admin} {...rest} />
              </div>
            )}
            <p className="browser-saved" role="status">
              {ready && loaded?.saved && "Saved. Ruru is using the new settings."}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
