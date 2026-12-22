import "./settings.css";
import { useCallback, useRef, useState } from "react";
import Dialog from "../app/Dialog";
import { DEFAULT_DYNAMIC_WALL, type AppInfo, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import type { WallSize } from "../wall/dynamic";
import type { AvailableUpdate } from "../app/updates";
import AppearancePage from "./AppearancePage";
import FrigatePage from "./FrigatePage";
import HomeAssistantPage from "./HomeAssistantPage";
import LeaveDialog from "./LeaveDialog";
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

type Page = "frigate" | "homeassistant" | "security" | "appearance" | "people" | "remote" | "updates";
const PAGES: { page: Page; title: string; icon: string }[] = [
  { page: "frigate", title: "Frigate", icon: "M3 6h12v12H3z M15 10l6-4v12l-6-4" },
  { page: "homeassistant", title: "Home Assistant", icon: "m3 11 9-8 9 8 M5 9v12h14V9 M10 21v-6h4v6" },
  { page: "security", title: "Security agent", icon: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4" },
  { page: "appearance", title: "Appearance", icon: "M3 5h18v14H3z M3 15l5-5 4 4 3-3 6 6" },
  { page: "people", title: "People", icon: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2 M16 3.5a4 4 0 0 1 0 7 M22 21v-2a5 5 0 0 0-3.5-4.8" },
  { page: "remote", title: "Remote access", icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c5 5 5 13 0 18 M12 3c-5 5-5 13 0 18" },
  { page: "updates", title: "Updates", icon: "M20 10a8 8 0 1 0-1 7 M20 4v6h-6" },
];

export default function SettingsDialog({ settings, info, onSaved, onChannelSaved, onAutoUpdateSaved, onMqttSaved, onWallSaved, onDynamicWallSaved, wallCameras = [], serverCameras = [], wallObjects = [], wallLayout, wallSize, onUpdate, onClose }: SettingsDialogProps) {
  const [page, setPage] = useState<Page>("frigate");
  const [frigateDraft, setFrigateDraft] = useState<string | null>(null);
  const unsaved = useRef(false);
  const hold = useCallback((now: boolean) => {
    unsaved.current = now;
  }, []);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const leave = (go: () => void) => (unsaved.current ? setLeaving({ go }) : go());
  const open = (next: Page) => next !== page && leave(() => setPage(next));

  return (
    <Dialog title="Settings" hideTitle className="settings-dialog" onClose={() => leave(onClose)}>
      <nav className="settings-nav" aria-label="Settings pages">
        <p className="settings-nav-title" aria-hidden="true">
          Settings
        </p>
        {PAGES.filter((item) => item.page !== "security" || info?.securityAgent).map((item) => (
          <button
            key={item.page}
            type="button"
            className={`nav-item${page === item.page ? " is-current" : ""}`}
            aria-current={page === item.page ? "page" : undefined}
            onClick={() => open(item.page)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d={item.icon} />
            </svg>
            <span>{item.title}</span>
          </button>
        ))}
      </nav>
      <button type="button" className="settings-close" aria-label="Close Settings" onClick={() => leave(onClose)}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </button>
      <Unsaved value={hold}>
        {page === "homeassistant" && <HomeAssistantPage mqtt={settings.mqtt} onSaved={onMqttSaved} onClose={onClose} />}
        {page === "people" && <PeoplePage onClose={onClose} />}
        {page === "remote" && <RemoteAccessPage onClose={onClose} />}
        {page === "security" && <SecurityAgentPage cameras={serverCameras} onClose={onClose} />}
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
          <UpdatesPage
            info={info}
            channel={settings.updateChannel}
            autoUpdate={settings.autoUpdate}
            onChannelSaved={onChannelSaved}
            onAutoUpdateSaved={onAutoUpdateSaved}
            onUpdate={onUpdate}
            onClose={onClose}
          />
        )}
        {page === "frigate" && <FrigatePage url={settings.frigateUrl} draft={frigateDraft} onDraft={setFrigateDraft} onSaved={onSaved} onClose={onClose} />}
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
    </Dialog>
  );
}
