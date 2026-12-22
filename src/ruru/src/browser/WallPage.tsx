import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "./arrange.css";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import GridLayout from "react-grid-layout";
import { getSettings, replaceLayout, saveWallOptions, setFullScreen, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import Dialog from "../app/Dialog";
import { cameraLabel } from "../app/frigate";
import { message } from "../settings/securityText";
import { COLUMNS, fromGridItems, GAP, hideCamera, ROW_RATIO, rowHeight, showCamera, toGridItems, type GridItem } from "../wall/layout";
import { settingsAddress, useGuard } from "./address";
import { arranged, MAX_ROWS, move, resize, sameLayout, type Direction } from "./arrange";
import PageLink from "./PageLink";

const ARROWS: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

/** An element's width, followed as the page resizes. */
function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [box, width] as const;
}

interface EditorProps {
  server: string;
  /** Every camera on that server, in Frigate's order. */
  cameras: string[];
  settings: Settings;
  onSettings: (settings: Settings) => void;
}

/** The wall as named boxes. Nothing changes on the wall until it is saved. */
function Editor({ server, cameras, settings, onSettings }: EditorProps) {
  const lock = settings.wall.lockRatio;
  const [box, width] = useWidth();
  const hint = useId();
  // The saved layout this one started from. Another one there when saving
  // means the wall was changed meanwhile.
  const [before, setBefore] = useState(settings.layouts[server] ?? null);
  const [layout, setLayout] = useState(() => arranged(cameras, settings.layouts[server]));
  const [past, setPast] = useState<SavedLayout[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [spoken, setSpoken] = useState("");
  /** The settings with the wall's own new layout, while asking what to do about it. */
  const [clash, setClash] = useState<Settings | null>(null);

  /** Opens the page they wanted, while asking whether to leave this one. */
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  useGuard(
    past.length > 0,
    useCallback((go: () => void) => setLeaving({ go }), []),
  );

  const items = toGridItems(layout.tiles);
  const hidden = layout.hidden.filter((camera) => cameras.includes(camera));
  const picked = items.some((item) => item.i === chosen) ? chosen : null;

  const change = (next: SavedLayout) => {
    if (saving || sameLayout(next, layout)) return;
    setPast((now) => [...now, layout]);
    setLayout(next);
    setSaved(false);
  };
  const place = (next: GridItem[]) => change(fromGridItems(next, layout.hidden, layout));

  const undo = () => {
    setLayout(past[past.length - 1]);
    setPast(past.slice(0, -1));
  };
  const hide = (camera: string) => {
    change(arranged(cameras, hideCamera(layout, camera)));
    setSpoken(`${cameraLabel(camera)} is hidden.`);
  };
  const add = (camera: string) => {
    change(arranged(cameras, showCamera(layout, camera)));
    setChosen(camera);
    if (hidden.length === 1) setAdding(false);
  };

  const onKey = (event: KeyboardEvent, camera: string) => {
    if (saving || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      // The box goes, so the keyboard moves to the one beside it.
      const cell = event.currentTarget.parentElement;
      (cell?.nextElementSibling ?? cell?.previousElementSibling)?.querySelector("button")?.focus();
      return hide(camera);
    }
    const direction = ARROWS[event.key];
    if (!direction) return;
    event.preventDefault();
    const next = event.shiftKey ? resize(items, camera, direction, lock) : move(items, camera, direction);
    place(next);
    const tile = next.find((item) => item.i === camera) as GridItem;
    setSpoken(`${cameraLabel(camera)}: column ${tile.x + 1}, row ${tile.y + 1}, ${tile.w} wide, ${tile.h} tall.`);
  };

  const save = async (over: SavedLayout | null) => {
    setSaving(true);
    setError(null);
    setClash(null);
    try {
      const answer = await replaceLayout(server, over, layout);
      if (answer.saved) {
        setBefore(answer.settings.layouts[server] ?? null);
        setPast([]);
        setSaved(true);
        onSettings(answer.settings);
      } else setClash(answer.settings);
    } catch (failure) {
      setError(message(failure));
    }
    setSaving(false);
  };
  const takeWall = (now: Settings) => {
    setBefore(now.layouts[server] ?? null);
    setLayout(arranged(cameras, now.layouts[server]));
    setPast([]);
    setClash(null);
    onSettings(now);
  };

  return (
    <section aria-label="Layout">
      <p className="arrange-hint" id={hint}>
        Drag a camera to move it, or its corner to resize. The wall follows when you save.
        <span className="arrange-keys"> On a keyboard, use the arrow keys to move the chosen camera, Shift and the arrow keys to resize it, and Delete to hide it.</span>
      </p>
      <div className="arrange" role="group" aria-label="Cameras on the wall" aria-describedby={hint}>
        <div ref={box}>
          {items.length === 0 && <p className="arrange-empty">Every camera is hidden. Choose Add camera to put one on the wall.</p>}
          <GridLayout
            className={lock ? "lock-ratio" : undefined}
            width={width}
            cols={COLUMNS}
            rowHeight={rowHeight(width)}
            margin={[GAP, GAP * ROW_RATIO]}
            containerPadding={[GAP, GAP]}
            layout={items.map((item) => ({ ...item, maxH: MAX_ROWS }))}
            compactType="vertical"
            isDraggable={!saving}
            isResizable={!saving}
            // A touch that drags is not a click, so this chooses the box.
            onDragStart={(_items, tile) => setChosen(tile.i)}
            onDragStop={place}
            onResizeStart={(_items, tile) => setChosen(tile.i)}
            onResize={(_items, _old, tile, placeholder) => {
              if (!lock) return;
              tile.h = tile.w;
              if (placeholder) placeholder.h = tile.h;
            }}
            onResizeStop={place}
          >
            {items.map(({ i: camera }) => (
              <div key={camera} className={`arrange-cell${camera === picked ? " is-chosen" : ""}`}>
                <button type="button" className="arrange-box" aria-pressed={camera === picked} onFocus={() => setChosen(camera)} onClick={() => setChosen(camera)} onKeyDown={(event) => onKey(event, camera)}>
                  {cameraLabel(camera)}
                </button>
              </div>
            ))}
          </GridLayout>
        </div>
      </div>
      <p className="visually-hidden" aria-live="polite">
        {spoken}
      </p>
      <div className="arrange-actions">
        <button type="button" className="browser-button is-primary" disabled={past.length === 0 || saving} onClick={() => void save(before)}>
          Save to wall
        </button>
        <button type="button" className="browser-button" disabled={past.length === 0 || saving} onClick={undo}>
          Undo
        </button>
        <button type="button" className="browser-button" aria-expanded={adding && hidden.length > 0} disabled={hidden.length === 0 || saving} onClick={() => setAdding((now) => !now)}>
          Add camera
        </button>
        <button type="button" className="browser-button" disabled={!picked || saving} onClick={() => picked && hide(picked)}>
          Hide camera
        </button>
      </div>
      {adding && hidden.length > 0 && (
        <div className="arrange-actions" role="group" aria-label="Hidden cameras">
          {hidden.map((camera) => (
            <button key={camera} type="button" className="browser-button" disabled={saving} onClick={() => add(camera)}>
              Show {cameraLabel(camera)}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <p className="browser-saved" role="status">
        {saved && "Saved. The wall has the new layout."}
      </p>
      {leaving && (
        <Dialog title="Leave without saving?" className="arrange-clash" onClose={() => setLeaving(null)}>
          <p>Your changes to the layout have not been saved to the wall, and will be lost.</p>
          <div className="arrange-actions">
            <button type="button" className="browser-button" data-autofocus onClick={() => setLeaving(null)}>
              Stay
            </button>
            <button type="button" className="browser-button is-danger" onClick={leaving.go}>
              Leave
            </button>
          </div>
        </Dialog>
      )}
      {clash && (
        <Dialog title="The wall has changed" className="arrange-clash" onClose={() => setClash(null)}>
          <p>Its layout was changed after you opened this page. Saving yours replaces it.</p>
          <div className="arrange-actions">
            <button type="button" className="browser-button" data-autofocus onClick={() => takeWall(clash)}>
              Use the wall’s layout
            </button>
            <button type="button" className="browser-button is-primary" onClick={() => void save(clash.layouts[server] ?? null)}>
              Replace it
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

/** The switches beside the editor. Each changes the wall straight away. */
function Display({ settings, onSettings }: { settings: Settings; onSettings: (settings: Settings) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (apply: (now: Settings) => Promise<Settings>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // Read again, so a choice made elsewhere meanwhile is kept.
      onSettings(await apply(await getSettings()));
    } catch (failure) {
      setError(message(failure));
    }
    setBusy(false);
  };
  const option = (key: "dynamicWall" | "lockRatio" | "fitToWindow", label: string) => (
    <label className="check">
      <input
        type="checkbox"
        checked={settings.wall[key]}
        onChange={(event) => {
          const on = event.target.checked;
          void change(async (now) => {
            const wall: WallOptions = { ...now.wall, [key]: on };
            await saveWallOptions(wall);
            return { ...now, wall };
          });
        }}
      />
      {label}
    </label>
  );

  return (
    <section className="arrange-display" aria-labelledby="wall-display" aria-busy={busy}>
      <h2 id="wall-display">Display</h2>
      {option("dynamicWall", "Dynamic wall")}
      {option("lockRatio", "Keep tiles 16:9")}
      {option("fitToWindow", "Fit to window")}
      <label className="check">
        <input
          type="checkbox"
          checked={settings.fullScreen}
          onChange={(event) => {
            const fullScreen = event.target.checked;
            void change(async (now) => {
              await setFullScreen(fullScreen);
              return { ...now, fullScreen };
            });
          }}
        />
        Full screen
      </label>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <p className="arrange-hint">
        These change the wall straight away. {!settings.mqtt.enabled && "Dynamic wall also needs Home Assistant turned on in Settings. "}
        More are in <PageLink to={settingsAddress("appearance")}>Appearance</PageLink>.
      </p>
    </section>
  );
}

interface WallPageProps {
  settings: Settings;
  /** The cameras on the Frigate server: undefined while asking, null when it can't be reached. */
  cameras: string[] | null | undefined;
  onSettings: (settings: Settings) => void;
  onRetry: () => void;
}

/** Wall: where each camera goes, and how the wall is drawn. */
export default function WallPage({ settings, cameras, onSettings, onRetry }: WallPageProps) {
  const server = settings.frigateUrl;
  // The editor stays open over the cameras last read, with what was changed in it.
  const [last, setLast] = useState<{ server: string; cameras: string[] } | null>(null);
  if (server && cameras?.length && (last?.server !== server || last.cameras.join("\n") !== cameras.join("\n"))) setLast({ server, cameras });
  const kept = last?.server === server ? last.cameras : null;
  const problem = cameras === null && (
    <div className="browser-problem">
      <p className="test-failed" role="alert">
        {kept ? "Ruru can’t reach Frigate, so these may not be all the cameras it has now. Your changes are kept." : "Ruru can’t reach Frigate, so the cameras can’t be arranged now."}
      </p>
      <button type="button" className="browser-button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
  const editor = () => {
    if (!server) {
      return (
        <p className="arrange-hint">
          There are no cameras yet. Enter your Frigate address in <PageLink to={settingsAddress("frigate")}>Settings</PageLink>.
        </p>
      );
    }
    if (kept) {
      return (
        <div>
          {problem}
          {cameras?.length === 0 && (
            <p className="test-failed" role="alert">
              Frigate has no cameras now. Your changes are kept.
            </p>
          )}
          <Editor key={server} server={server} cameras={kept} settings={settings} onSettings={onSettings} />
        </div>
      );
    }
    if (cameras === undefined) return <p className="arrange-hint">Loading…</p>;
    return problem || <p className="arrange-hint">Frigate has no cameras.</p>;
  };
  return (
    <div className="arrange-page">
      <h1>Arrange the wall</h1>
      <div className="arrange-columns">
        {editor()}
        <Display settings={settings} onSettings={onSettings} />
      </div>
    </div>
  );
}
