import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_DYNAMIC_WALL, type AppInfo, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import type { AvailableUpdate } from "../app/updates";
import type { SettingsPage } from "../browser/address";
import { startLayout, useLayout } from "../browser/layout";
import Icon from "../ui/Icon";
import type { WallSize } from "../wall/dynamic";
import AppearancePage from "./AppearancePage";
import Frame, { ListItem } from "./Frame";
import FrigatePage from "./FrigatePage";
import HomeAssistantPage from "./HomeAssistantPage";
import HostControls from "./HostControls";
import LeaveDialog from "./LeaveDialog";
import { firstPage, pagesFor, titleOf } from "./pages";
import PeoplePage from "./PeoplePage";
import RemoteAccessPage from "./RemoteAccessPage";
import SecurityAgentPage from "./SecurityAgentPage";
import { Unsaved } from "./unsaved";
import UpdatesPage from "./UpdatesPage";

interface SettingsDialogProps {
  settings: Settings;
  info: AppInfo | null;
  onSaved: (settings: Settings) => void;
  onChannelSaved: (settings: Settings) => void;
  onMqttSaved: (settings: Settings) => void;
  onWallSaved: (options: WallOptions) => void;
  onDynamicWallSaved?: (settings: Settings) => void;
  wallCameras?: string[];
  serverCameras?: string[];
  wallObjects?: string[];
  wallLayout?: SavedLayout;
  wallSize?: WallSize;
  onAutoUpdateSaved: (settings: Settings) => void;
  onUpdate: (update: AvailableUpdate | null) => void;
  onClose: () => void;
}

function useOwnLayout() {
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    if (dataset.layout) return;
    const stop = startLayout();
    return () => {
      stop();
      delete dataset.layout;
      delete dataset.rail;
    };
  }, []);
  return useLayout();
}

export default function SettingsDialog({ settings, info, onSaved, onChannelSaved, onAutoUpdateSaved, onMqttSaved, onWallSaved, onDynamicWallSaved, wallCameras = [], serverCameras = [], wallObjects = [], wallLayout, wallSize, onUpdate, onClose }: SettingsDialogProps) {
  const phone = useOwnLayout().layout === "phone";
  const [chosen, setChosen] = useState<SettingsPage | null>(null);
  const [first] = useState(() => firstPage(info, settings));
  const page = chosen ?? first;
  const [frigateDraft, setFrigateDraft] = useState<string | null>(null);
  const unsaved = useRef(false);
  const hold = useCallback((now: boolean) => {
    unsaved.current = now;
  }, []);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const leave = (go: () => void) => (unsaved.current ? setLeaving({ go }) : go());
  const open = (next: SettingsPage | null) => next !== (phone ? chosen : page) && leave(() => setChosen(next));

  return (
    <Frame
      page={page}
      title={titleOf(page)}
      phone={phone}
      chosen={chosen !== null}
      list={pagesFor(info).map((item) => (
        <button
          key={item.page}
          type="button"
          data-page={item.page}
          className="settings-link"
          aria-current={(phone ? chosen : page) === item.page ? "page" : undefined}
          onClick={() => open(item.page)}
        >
          <ListItem item={item} />
        </button>
      ))}
      back={
        <button type="button" className="settings-back" aria-label="Back to Settings" onClick={() => open(null)}>
          <Icon name="chevron-left" />
          Settings
        </button>
      }
      onClose={() => leave(onClose)}
    >
      <Unsaved value={hold}>
        {(!phone || chosen) && (
          <>
            {page === "home-assistant" && <HomeAssistantPage mqtt={settings.mqtt} onSaved={onMqttSaved} onClose={onClose} />}
            {page === "host-controls" && <HostControls mqttEnabled={settings.mqtt.enabled} />}
            {page === "people" && <PeoplePage />}
            {page === "remote-access" && <RemoteAccessPage />}
            {page === "security-agent" && <SecurityAgentPage cameras={serverCameras} onClose={onClose} />}
            {page === "appearance" && (
              <AppearancePage
                wall={settings.wall}
                mqttEnabled={settings.mqtt.enabled}
                server={settings.frigateUrl}
                dynamic={(settings.frigateUrl ? settings.dynamicWalls[settings.frigateUrl] : undefined) ?? DEFAULT_DYNAMIC_WALL}
                cameras={wallCameras}
                objects={wallObjects}
                layout={wallLayout}
                wallSize={wallSize ?? { width: window.innerWidth, height: window.innerHeight }}
                onSaved={onWallSaved}
                onDynamicSaved={(saved) => (onDynamicWallSaved ? onDynamicWallSaved(saved) : onWallSaved(saved.wall))}
                onClose={onClose}
              />
            )}
            {page === "updates" && (
              <UpdatesPage info={info} channel={settings.updateChannel} autoUpdate={settings.autoUpdate} onChannelSaved={onChannelSaved} onAutoUpdateSaved={onAutoUpdateSaved} onUpdate={onUpdate} />
            )}
            {page === "frigate" && <FrigatePage url={settings.frigateUrl} draft={frigateDraft} onDraft={setFrigateDraft} onSaved={onSaved} onClose={onClose} />}
          </>
        )}
      </Unsaved>
      {leaving && (
        <LeaveDialog
          onStay={() => setLeaving(null)}
          onLeave={() => {
            setLeaving(null);
            leaving.go();
          }}
        />
      )}
    </Frame>
  );
}
