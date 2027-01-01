import "./App.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appInfo, type AppInfo } from "./app/api";
import { RETRY_DELAYS_MS, cameraLabel, type Camera } from "./app/frigate";
import { isMac, shortcutFor } from "./app/keys";
import Owl from "./app/Owl";
import { DEFAULT_DYNAMIC_WALL, DEFAULT_MQTT_SETTINGS, DEFAULT_WALL_OPTIONS, cameraActivity, frigateCameras, getSettings, onActivityLost, onCameraActivity, onFullScreenChanged, onLayoutChanged, onOpenSettings, onSettingsChanged, onWallCommand, reportTileProblem, reportWallState, saveLayout, saveWallOptions, setFullScreen, type Activity, type SavedLayout, type Settings, type WallOptions } from "./app/api";
import UpdateNotice from "./app/UpdateNotice";
import UpdatePrompt from "./app/UpdatePrompt";
import { findUpdate, onUpdateStatus, versionLabel, type AvailableUpdate, type UpdateStatus } from "./app/updates";
import Button from "./ui/Button";
import { Names } from "./ui/names";
import { message } from "./settings/securityText";
import SettingsDialog from "./settings/SettingsDialog";
import UnreadableSettings from "./settings/UnreadableSettings";
import { keepUnchanged } from "./wall/activity";
import { EMPTY_LAYOUT, hideCamera, showCamera, wallPlacements } from "./wall/layout";
import { tileMenu, type MenuItem, type MenuSection } from "./wall/menu";
import type { StreamKind } from "./wall/streams";
import Connecting from "./wall/Connecting";
import { useLasting } from "./app/useLasting";
import { EveryCameraHidden, NoCameras } from "./wall/EmptyWall";
import NoDecoder from "./wall/NoDecoder";
import { playsAnyVideo } from "./wall/player";
import StreamsOff from "./wall/StreamsOff";
import Wall from "./wall/Wall";
import Toolbar from "./wall/Toolbar";
import WallMenu from "./wall/WallMenu";
import type { WallSize } from "./wall/dynamic";
import { useDynamicWall } from "./wall/useDynamicWall";

const TOOLBAR_HIDE_MS = 2500;

export const CONNECTING_MS = 20_000;
export const WALL_DOWN_AFTER_MS = 10_000;
const NO_SETTINGS: Settings = { frigateUrl: null, fullScreen: false, wall: DEFAULT_WALL_OPTIONS, updateChannel: "stable", autoUpdate: false, mqtt: DEFAULT_MQTT_SETTINGS, layouts: {}, dynamicWalls: {} };

const NO_CAMERAS: string[] = [];

function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [notSaved, setNotSaved] = useState<{ server: string; why: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [maximised, setMaximised] = useState<string | null>(null);
  const [reconnects, setReconnects] = useState<Record<string, number>>({});
  const [automatic, setAutomatic] = useState<Record<string, StreamKind>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; camera?: string } | null>(null);
  const [live, setLive] = useState(() => document.visibilityState !== "hidden");
  const [streams, setStreamsOn] = useState(true);
  const [connected, setConnected] = useState<string[]>([]);
  const [connectDone, setConnectDone] = useState(false);
  const restartConnecting = useCallback(() => {
    setConnected([]);
    setConnectDone(false);
  }, []);
  const streamsRef = useRef(true);
  const setStreams = useCallback(
    (on: boolean) => {
      if (on === streamsRef.current) return;
      streamsRef.current = on;
      setStreamsOn(on);
      if (on) restartConnecting();
      else setEditing(false);
    },
    [restartConnecting],
  );
  const [activity, setActivityNow] = useState<Activity>({});
  const [activityAt, setActivityAt] = useState(() => Date.now());
  const setActivity = useCallback((next: Activity) => {
    setActivityNow((before) => keepUnchanged(before, next));
    setActivityAt(Date.now());
  }, []);
  const [activityLost, setActivityLost] = useState(0);
  useEffect(() => {
    let current = true;
    let stop: (() => void) | null = null;
    void onActivityLost(() => {
      if (current) setActivityLost((count) => count + 1);
    }).then((unlisten) => {
      if (current) stop = unlisten;
      else unlisten();
    });
    return () => {
      current = false;
      stop?.();
    };
  }, []);
  const [wallSize, setWallSize] = useState<WallSize>(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const onWallSize = useCallback((size: WallSize) => {
    setWallSize((now) => (now.width === size.width && now.height === size.height ? now : size));
  }, []);
  const [toolbar, setToolbar] = useState(true);
  const toolbarTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const url = settings?.frigateUrl ?? null;

  useEffect(() => {
    appInfo()
      .then(setInfo)
      .catch(() => {});
  }, []);

  const channelSwitches = useRef(0);
  const askToUpdate = settings ? !settings.autoUpdate : null;
  const checkedAtStartup = useRef(false);
  useEffect(() => {
    if (askToUpdate === null || checkedAtStartup.current) return;
    checkedAtStartup.current = true;
    if (!askToUpdate) return;
    const switches = channelSwitches.current;
    void findUpdate().then((found) => {
      if (switches === channelSwitches.current) setUpdate(found);
    });
  }, [askToUpdate]);

  useEffect(() => {
    let current = true;
    let stop = () => {};
    void onUpdateStatus((status) => {
      setUpdateStatus(status);
    }).then((unlisten) => {
      if (current) stop = unlisten;
      else unlisten();
    });
    return () => {
      current = false;
      stop();
    };
  }, []);

  useEffect(() => {
    getSettings()
      .then(setSettings)
      .catch((error: unknown) => {
        setUnreadable(message(error));
        setSettings(NO_SETTINGS);
      });
  }, []);

  const currentUrl = useRef<string | null>(null);
  const [failed, setFailed] = useState<{ server: string | null; count: number }>({ server: null, count: 0 });
  const failures = failed.server === url ? failed.count : 0;
  const discover = useCallback(
    (server: string) =>
      frigateCameras(server)
        .then(
          (found) => {
            if (currentUrl.current !== server) return;
            setCameras((now) => (JSON.stringify(now) === JSON.stringify(found) ? now : found));
            setDiscoveryError(null);
            setFailed({ server, count: 0 });
          },
          (error: unknown) => {
            if (currentUrl.current !== server) return;
            setDiscoveryError(String(error));
            setFailed((last) => ({ server, count: last.server === server ? last.count + 1 : 1 }));
          },
        )
        .then(() => setRefresh((count) => count + 1)),
    [],
  );

  useEffect(() => {
    currentUrl.current = url;
    if (!url) return;
    void discover(url);
    const onFocus = () => void discover(url);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [url, discover]);

  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(
    (server: string) => {
      setAttempt((count) => count + 1);
      void discover(server);
    },
    [discover],
  );
  useEffect(() => {
    if (failures === 0 || !url) return;
    const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1];
    const timer = setTimeout(() => retry(url), delay);
    return () => clearTimeout(timer);
  }, [failures, url, retry]);

  useEffect(() => {
    const onVisibility = () => setLive(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const fullScreenRef = useRef(false);
  useEffect(() => {
    fullScreenRef.current = settings?.fullScreen ?? false;
  }, [settings]);
  const changeFullScreen = useCallback((next: boolean) => {
    fullScreenRef.current = next;
    setSettings((current) => ({ ...(current ?? NO_SETTINGS), fullScreen: next }));
    void setFullScreen(next).catch(() => {});
  }, []);
  const toggleFullScreen = useCallback(() => changeFullScreen(!fullScreenRef.current), [changeFullScreen]);

  const wallRef = useRef<WallOptions | null>(null);
  useEffect(() => {
    wallRef.current = settings?.wall ?? null;
  }, [settings]);
  const changeDynamicWall = useCallback((on: boolean) => {
    const wall = wallRef.current;
    if (!wall || wall.dynamicWall === on) return;
    const next = { ...wall, dynamicWall: on };
    wallRef.current = next;
    setSettings((current) => (current ? { ...current, wall: next } : current));
    void saveWallOptions(next).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shortcut = shortcutFor(event);
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === "settings") setSettingsOpen(true);
      else toggleFullScreen();
    };
    window.addEventListener("keydown", onKey);
    let current = true;
    const stops: (() => void)[] = [];
    const keep = (unlisten: () => void) => {
      if (current) stops.push(unlisten);
      else unlisten();
    };
    void onOpenSettings(() => setSettingsOpen(true)).then(keep);
    void onFullScreenChanged((fullScreen) => {
      fullScreenRef.current = fullScreen;
      setSettings((now) => ({ ...(now ?? NO_SETTINGS), fullScreen }));
    }).then(keep);
    return () => {
      current = false;
      window.removeEventListener("keydown", onKey);
      stops.forEach((stop) => stop());
    };
  }, [toggleFullScreen]);

  useEffect(() => {
    let current = true;
    let heard = false;
    let stop: (() => void) | null = null;
    void onCameraActivity((next) => {
      heard = true;
      if (current) setActivity(next);
    }).then((unlisten) => {
      if (!current) return unlisten();
      stop = unlisten;
      cameraActivity()
        .then((now) => {
          if (current && !heard) setActivity(now);
        })
        .catch(() => {});
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [setActivity]);

  const takeUrl = useCallback(
    (saved: Settings) => {
      if (saved.frigateUrl !== currentUrl.current) {
        setCameras(null);
        setDiscoveryError(null);
        restartConnecting();
      } else if (saved.frigateUrl) void discover(saved.frigateUrl);
    },
    [discover, restartConnecting],
  );
  const updatesRef = useRef("");
  useEffect(() => {
    updatesRef.current = `${settings?.updateChannel} ${settings?.autoUpdate}`;
  }, [settings]);
  useEffect(() => {
    let current = true;
    let stop: (() => void) | null = null;
    void onSettingsChanged((saved) => {
      if (!current) return;
      if (`${saved.updateChannel} ${saved.autoUpdate}` !== updatesRef.current) {
        channelSwitches.current += 1;
        setUpdate(null);
      }
      if (saved.frigateUrl !== currentUrl.current) takeUrl(saved);
      setSettings((now) => (now ? { ...saved, layouts: now.layouts, fullScreen: now.fullScreen } : saved));
    }).then((unlisten) => {
      if (current) stop = unlisten;
      else unlisten();
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [takeUrl]);

  useEffect(() => {
    let current = true;
    let stop: (() => void) | null = null;
    void onLayoutChanged(({ server, layout }) => {
      if (!current) return;
      setNotSaved(null);
      setSettings((now) => now && { ...now, layouts: { ...now.layouts, [server]: layout } });
    }).then((unlisten) => {
      if (current) stop = unlisten;
      else unlisten();
    });
    return () => {
      current = false;
      stop?.();
    };
  }, []);

  useEffect(() => {
    let current = true;
    let stop: (() => void) | null = null;
    void onWallCommand((command) => {
      if (!current) return;
      switch (command.kind) {
        case "maximise":
          setMaximised(command.camera);
          break;
        case "restore":
          setMaximised(null);
          break;
        case "fullScreen":
          if (command.on !== fullScreenRef.current) changeFullScreen(command.on);
          break;
        case "streams":
          setStreams(command.on);
          break;
        case "dynamicWall":
          changeDynamicWall(command.on);
          break;
      }
    }).then((unlisten) => {
      if (current) stop = unlisten;
      else unlisten();
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [changeFullScreen, setStreams, changeDynamicWall]);

  const wake = () => {
    setToolbar(true);
    if (toolbarTimer.current) clearTimeout(toolbarTimer.current);
    toolbarTimer.current = setTimeout(() => setToolbar(false), TOOLBAR_HIDE_MS);
  };
  useEffect(() => {
    toolbarTimer.current = setTimeout(() => setToolbar(false), TOOLBAR_HIDE_MS);
    return () => {
      if (toolbarTimer.current) clearTimeout(toolbarTimer.current);
    };
  }, []);

  const layout = url ? settings?.layouts[url] : undefined;
  const changeLayout = useCallback((next: SavedLayout) => {
    if (!url) return;
    setSettings((current) => (current ? { ...current, layouts: { ...current.layouts, [url]: next } } : current));
    saveLayout(url, next).then(
      () => setNotSaved(null),
      (error: unknown) => setNotSaved({ server: url, why: message(error) }),
    );
  }, [url]);

  const wallOptions = settings?.wall ?? DEFAULT_WALL_OPTIONS;
  const changeWall = (change: Partial<WallOptions>) => {
    const next = { ...wallOptions, ...change };
    setSettings((current) => ({ ...(current ?? NO_SETTINGS), wall: next }));
    void saveWallOptions(next).catch(() => {});
  };

  const fullScreenNow = settings?.fullScreen ?? false;
  const dynamicWallOn = wallOptions.dynamicWall;
  const onWallNow = url && cameras ? wallPlacements(cameras.map((camera) => camera.name), layout).map((tile) => tile.camera) : null;
  const onWallKey = onWallNow ? JSON.stringify(onWallNow) : null;
  const onWall = useMemo(() => (onWallKey === null ? null : (JSON.parse(onWallKey) as string[])), [onWallKey]);
  const wallObjects = [...new Set((cameras ?? []).filter((camera) => onWall?.includes(camera.name)).flatMap((camera) => camera.trackedObjects ?? []))].sort();
  const shownMaximised = maximised && onWall?.includes(maximised) ? maximised : null;
  if (maximised && onWall && !shownMaximised) setMaximised(null);

  const allConnected = onWall !== null && onWall.every((camera) => connected.includes(camera));
  if (allConnected && !connectDone) setConnectDone(true);
  const connectingCameras = onWall !== null && onWall.length > 0 && streams && !connectDone;
  useEffect(() => {
    if (!connectingCameras) return;
    const timer = setTimeout(() => setConnectDone(true), CONNECTING_MS);
    return () => clearTimeout(timer);
  }, [connectingCameras]);
  const [reconnecting, setReconnecting] = useState<string[]>([]);
  const onReconnecting = useCallback((camera: string, now: boolean) => {
    setReconnecting((list) => (list.includes(camera) === now ? list : now ? [...list, camera] : list.filter((name) => name !== camera)));
  }, []);
  const reconnectingOnWall = onWall?.filter((camera) => reconnecting.includes(camera)).length ?? 0;
  const wallDown = onWall !== null && streams && live && !editing && !connectingCameras && reconnectingOnWall > onWall.length / 2;
  const showWallDown = useLasting(wallDown, WALL_DOWN_AFTER_MS);
  const onPlaying = useCallback((camera: string) => {
    setConnected((now) => (now.includes(camera) ? now : [...now, camera]));
  }, []);
  useEffect(() => {
    if (onWallKey === null) return;
    const report = { maximised: shownMaximised, fullScreen: fullScreenNow, windowShown: live, streams, dynamicWall: dynamicWallOn, cameras: JSON.parse(onWallKey) as string[] };
    void reportWallState(report).catch(() => {});
  }, [onWallKey, shownMaximised, fullScreenNow, live, streams, dynamicWallOn]);
  const [noDecoder, setNoDecoder] = useState(false);
  const onProblem = useCallback((camera: string, problem: boolean, playing: boolean) => {
    if (playing) setNoDecoder(false);
    else if (problem && !playsAnyVideo()) setNoDecoder(true);
    void reportTileProblem(camera, problem, playing).catch(() => {});
  }, []);

  const showNoDecoder = noDecoder && streams && !editing && onWall !== null && onWall.length > 0;

  const dynamicWall = (url ? settings?.dynamicWalls[url] : undefined) ?? DEFAULT_DYNAMIC_WALL;
  const priorityKey = JSON.stringify(dynamicWall.priorityCameras);
  const priority = useMemo(() => JSON.parse(priorityKey) as string[], [priorityKey]);
  const ignoredKey = JSON.stringify(dynamicWall.ignoredObjects);
  const ignoredObjects = useMemo(() => JSON.parse(ignoredKey) as string[], [ignoredKey]);
  const [dynamicView, dismissDynamic] = useDynamicWall({
    enabled: wallOptions.dynamicWall && (settings?.mqtt.enabled ?? false) && streams,
    cameras: onWall ?? NO_CAMERAS,
    activity,
    activityAt,
    priority,
    ignored: ignoredObjects,
    reset: `${url ?? ""}\n${streams}\n${activityLost}`,
  });
  const heroSlotsKey = JSON.stringify(dynamicWall.heroSlots);
  const heroSlots = useMemo(() => JSON.parse(heroSlotsKey) as string[], [heroSlotsKey]);
  const dynamicShown = dynamicView.kind !== "overview" && !shownMaximised && !editing;
  useEffect(() => {
    if (!dynamicShown || settingsOpen || menu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissDynamic();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dynamicShown, settingsOpen, menu, dismissDynamic]);

  const onAutomatic = useCallback((camera: string, stream: StreamKind) => {
    setAutomatic((now) => (now[camera] === stream ? now : { ...now, [camera]: stream }));
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);
  const fullScreen = settings?.fullScreen ?? false;
  const wallItems: MenuItem[] = [
    { label: "Settings…", onSelect: () => setSettingsOpen(true) },
    ...(url && cameras?.length
      ? [
          ...(streams ? [{ label: editing ? "Done editing" : "Edit layout", onSelect: () => setEditing((now) => !now) }] : []),
          { label: streams ? "Stop streams" : "Start streams", onSelect: () => setStreams(!streams) },
          { label: "Fit to window", kind: "checkbox" as const, checked: wallOptions.fitToWindow, onSelect: () => changeWall({ fitToWindow: !wallOptions.fitToWindow }) },
          ...(settings?.mqtt.enabled
            ? [{ label: "Show activity", kind: "checkbox" as const, checked: wallOptions.activity, onSelect: () => changeWall({ activity: !wallOptions.activity }) }]
            : []),
        ]
      : []),
    { label: fullScreen ? "Exit full screen" : "Enter full screen", onSelect: toggleFullScreen },
  ];
  const sections: MenuSection[] = [];
  const target = cameras?.find((camera) => camera.name === menu?.camera);
  if (target && cameras) {
    const tiles = wallPlacements(cameras.map((camera) => camera.name), layout);
    const name = target.name;
    sections.push(...tileMenu({
      label: cameraLabel(name),
      maximised: maximised === name,
      twoStreams: target.mainStream !== target.subStream,
      choice: tiles.find((tile) => tile.camera === name)?.stream,
      automatic: automatic[name] ?? "sub",
      streamInfo: wallOptions.streamInfo,
      onMaximise: () => setMaximised((now) => (now === name ? null : name)),
      onReconnect: () => setReconnects((now) => ({ ...now, [name]: (now[name] ?? 0) + 1 })),
      onHide: () => {
        setMaximised((now) => (now === name ? null : now));
        changeLayout(hideCamera({ tiles, hidden: layout?.hidden ?? [] }, name));
      },
      onStreamInfo: () => changeWall({ streamInfo: !wallOptions.streamInfo }),
      onStream: (stream) => changeLayout({
        hidden: layout?.hidden ?? [],
        tiles: tiles.map((tile) => tile.camera === name ? { ...tile, stream } : tile),
      }),
    }));
  }
  sections.push({ items: wallItems });
  const settingsKey = isMac() ? "⌘ ," : "Ctrl+,";
  const hidden = layout?.hidden ?? [];
  const nameKey = JSON.stringify((cameras ?? []).map((camera) => cameraLabel(camera.name)));
  const names = useMemo(() => new Set(JSON.parse(nameKey) as string[]), [nameKey]);
  const showToolbar = toolbar || editing || !url;
  const version = info ? versionLabel(info, settings?.updateChannel ?? "stable") : null;

  return (
    <Names value={names}>
      <main
        className={`window${url ? " has-wall" : ""}`}
        onPointerMove={wake}
        onContextMenu={(event) => {
          if ((event.target as Element).closest('[role="dialog"]')) return;
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, camera: (event.target as Element).closest<HTMLElement>("[data-camera]")?.dataset.camera });
        }}
      >
        <Toolbar
          shown={showToolbar}
          editing={editing}
          editable={streams && Boolean(url && cameras?.length)}
          version={version}
          options={wallOptions}
          hidden={hidden}
          settingsKey={settingsKey}
          onEdit={setEditing}
          onOptions={changeWall}
          onShow={(camera) => changeLayout(showCamera(layout ?? EMPTY_LAYOUT, camera))}
          onReset={() => changeLayout(EMPTY_LAYOUT)}
          onSettings={() => setSettingsOpen(true)}
        />

        {unreadable !== null && (
          <UnreadableSettings
            why={unreadable}
            onSettings={(fresh) => {
              setUnreadable(null);
              setSettings(fresh);
            }}
          />
        )}
        {settings && !url && unreadable === null && (
          <section className="window-start">
            <Owl mood="awake" className="on-wall" />
            <h1>Ruru</h1>
            <p className="window-tagline">Eyes on every camera</p>
            <p>Enter your Frigate address to see your cameras.</p>
            <Button kind="main" onClick={() => setSettingsOpen(true)}>
              Connect to Frigate
            </Button>
          </section>
        )}

        {url && cameras === null && (
          <Connecting stage="frigate" server={url} error={discoveryError} attempt={attempt} onRetry={() => retry(url)} onSettings={() => setSettingsOpen(true)} />
        )}
        {url && cameras && discoveryError && (
          <p className="window-wrong" role="alert">
            {discoveryError}
          </p>
        )}
        {url && !discoveryError && notSaved?.server === url && (
          <p className="window-wrong is-low" role="alert">
            The new layout is not saved, so it is gone when Ruru restarts. {notSaved.why}
          </p>
        )}
        {url && cameras && cameras.length === 0 && <NoCameras onCheck={() => void discover(url)} />}
        {url && cameras && cameras.length > 0 && streams && onWall?.length === 0 && !editing && (
          <EveryCameraHidden count={cameras.length} onShowAll={() => changeLayout(EMPTY_LAYOUT)} onEdit={() => setEditing(true)} />
        )}
        {url && cameras && cameras.length > 0 && !streams && (
          <StreamsOff homeAssistant={settings?.mqtt.enabled ?? false} onStart={() => setStreams(true)} />
        )}
        {url && cameras && cameras.length > 0 && streams && (
          <Wall
            base={url}
            cameras={cameras}
            layout={layout}
            live={live}
            editing={editing}
            lockRatio={wallOptions.lockRatio}
            mainWhenEnlarged={wallOptions.mainWhenEnlarged}
            fitToWindow={wallOptions.fitToWindow}
            streamInfo={wallOptions.streamInfo}
            activity={wallOptions.activity ? activity : undefined}
            activityStyle={wallOptions.activityStyle}
            refresh={refresh}
            maximised={maximised}
            onMaximise={setMaximised}
            reconnects={reconnects}
            onAutomatic={onAutomatic}
            onProblem={onProblem}
            onPlaying={onPlaying}
            onReconnecting={onReconnecting}
            onLayout={changeLayout}
            dynamic={dynamicView}
            heroSlots={heroSlots}
            onSize={onWallSize}
          />
        )}

        {showNoDecoder && <NoDecoder />}
        {connectingCameras && !showNoDecoder && <Connecting stage="cameras" cameras={onWall} connected={connected} />}
        {showWallDown && !showNoDecoder && onWall && <Connecting stage="reconnecting" cameras={onWall} reconnecting={reconnecting} />}

        {menu && <WallMenu x={menu.x} y={menu.y} sections={sections} onClose={closeMenu} />}
        {settingsOpen && settings && (
          <SettingsDialog
            settings={settings}
            info={info}
            onChannelSaved={(saved) => {
              channelSwitches.current += 1;
              setSettings(saved);
            }}
            onMqttSaved={setSettings}
            onWallSaved={(wall) => setSettings((current) => ({ ...(current ?? NO_SETTINGS), wall }))}
            onDynamicWallSaved={setSettings}
            wallCameras={onWall ?? []}
            serverCameras={cameras?.map((camera) => camera.name) ?? NO_CAMERAS}
            wallObjects={wallObjects}
            wallLayout={layout}
            wallSize={wallSize}
            onAutoUpdateSaved={(saved) => {
              channelSwitches.current += 1;
              setSettings(saved);
            }}
            onUpdate={setUpdate}
            onSaved={(saved) => {
              setSettings(saved);
              takeUrl(saved);
            }}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        {updateStatus ? (
          <UpdateNotice status={updateStatus} onClose={() => setUpdateStatus(null)} />
        ) : (
          update && <UpdatePrompt update={update} onClose={() => setUpdate(null)} />
        )}
        {!url && (
          <footer className="window-foot number" aria-label="About Ruru">
            {version && <span>{version}</span>}
          </footer>
        )}
      </main>
    </Names>
  );
}

export default App;
