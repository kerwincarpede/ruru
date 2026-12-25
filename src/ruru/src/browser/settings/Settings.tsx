import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_DYNAMIC_WALL, type Settings as SavedSettings } from "../../app/api";
import type { Camera } from "../../app/frigate";
import { versionLabel } from "../../app/updates";
import { PROVIDERS } from "../../settings/aiDraft";
import AppearancePage from "../../settings/AppearancePage";
import Frame, { ListItem } from "../../settings/Frame";
import FrigatePage from "../../settings/FrigatePage";
import HomeAssistantPage from "../../settings/HomeAssistantPage";
import HostControls from "../../settings/HostControls";
import { firstPage, pagesFor, titleOf } from "../../settings/pages";
import PeoplePage from "../../settings/PeoplePage";
import RemoteAccessPage from "../../settings/RemoteAccessPage";
import SecurityAgentPage from "../../settings/SecurityAgentPage";
import { Unsaved } from "../../settings/unsaved";
import UpdatesPage from "../../settings/UpdatesPage";
import Button from "../../ui/Button";
import Icon from "../../ui/Icon";
import State, { Loading } from "../../ui/State";
import { wallPlacements } from "../../wall/layout";
import { SETTINGS, settingsAddress, type SettingsPage } from "../address";
import { goBackTo } from "../history";
import { LiveOver } from "../home/LiveBar";
import { useLayout } from "../layout";
import PageLink from "../PageLink";
import { useTitle } from "../title";
import type { Admin, Loaded, Services } from "../useAdmin";

const PREVIEW_SIZE = { width: 1920, height: 1080 };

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

function Form({ page, loaded, admin, onDiscard, onSignedOut, onUpdated, onInstalled }: Pick<SettingsProps, "admin" | "onSignedOut" | "onUpdated" | "onInstalled"> & { page: SettingsPage; loaded: Loaded; onDiscard: () => void }) {
  const { settings, info } = loaded;
  const { save } = admin;
  const kept = (next: SavedSettings) => {
    admin.change(() => next);
    admin.markSaved(true);
  };
  const url = settings.frigateUrl;
  const layout = url ? settings.layouts[url] : undefined;
  const found = admin.cameras ?? [];
  const onWall = url ? wallPlacements(found.map((camera) => camera.name), layout).map((tile) => tile.camera) : [];
  const objects = [...new Set(found.filter((camera) => onWall.includes(camera.name)).flatMap((camera) => camera.trackedObjects ?? []))].sort();
  switch (page) {
    case "frigate":
      return <FrigatePage remote url={url} onSaved={(next) => save(() => next)} onDiscard={onDiscard} />;
    case "home-assistant":
      return <HomeAssistantPage remote mqtt={settings.mqtt} onSaved={(next) => save(() => next)} onDiscard={onDiscard} />;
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
          onDiscard={onDiscard}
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
          info={info}
          channel={settings.updateChannel}
          autoUpdate={settings.autoUpdate}
          onChannelSaved={kept}
          onAutoUpdateSaved={kept}
          onUpdate={onUpdated}
          onInstalled={onInstalled}
        />
      );
  }
}

export default function Settings({ page, admin, onClose, onSignOut, ...rest }: SettingsProps) {
  const phone = useLayout().layout === "phone";
  const [discards, setDiscards] = useState(0);
  const { loaded, failure } = admin;
  const shown = page ?? (phone || !loaded ? null : firstPage(loaded.info, loaded.settings));
  const mark = useRef(admin.markSaved);
  useEffect(() => {
    mark.current = admin.markSaved;
  });
  const hold = useCallback((unsaved: boolean) => {
    if (unsaved) mark.current(false);
  }, []);
  useTitle(titleOf(page) ?? "Settings", true);
  const ready = admin.fresh;
  return (
    <Frame
      page={shown}
      title={titleOf(shown)}
      phone={phone}
      chosen={page !== null}
      saved={ready && loaded?.saved}
      revision={loaded?.revision}
      list={
        loaded &&
        pagesFor(loaded.info).map((item) => (
          <PageLink key={item.page} instead={!phone} stay={!phone && shown === item.page} to={settingsAddress(item.page)} className={`settings-link${!page && shown === item.page ? " is-beside" : ""}`} current={page === item.page ? "page" : undefined}>
            <ListItem item={item} summary={summary(item.page, loaded, admin.cameras, admin.services)} />
          </PageLink>
        ))
      }
      foot={
        <Button kind="flat" className="settings-out" onClick={onSignOut}>
          Sign out
        </Button>
      }
      above={<LiveOver />}
      back={
        <button type="button" className="settings-back" aria-label="Back to Settings" onClick={() => goBackTo(SETTINGS)}>
          <Icon name="chevron-left" />
          Settings
        </button>
      }
      onClose={onClose}
    >
      {failure !== null && (
        <State mood="puzzled" alert>
          <p>{failure.why}</p>
          <Button kind="main" onClick={admin.retry}>
            Try again
          </Button>
        </State>
      )}
      {failure === null && !ready && <Loading />}
      {failure === null && ready && loaded && shown && (
        <Unsaved key={`${shown} ${loaded.read} ${loaded.revision} ${discards}`} value={hold}>
          <Form page={shown} loaded={loaded} admin={admin} onDiscard={() => setDiscards((now) => now + 1)} {...rest} />
        </Unsaved>
      )}
    </Frame>
  );
}
