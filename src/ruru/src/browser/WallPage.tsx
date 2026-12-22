import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "./arrange.css";
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import GridLayout from "react-grid-layout";
import { getSettings, replaceLayout, saveWallOptions, setFullScreen, type SavedLayout, type Settings, type WallOptions } from "../app/api";
import Dialog from "../app/Dialog";
import { cameraLabel } from "../app/frigate";
import LeaveGuard from "../settings/LeaveGuard";
import { message } from "../settings/securityText";
import { COLUMNS, fromGridItems, GAP, hideCamera, ROW_RATIO, rowHeight, showCamera, toGridItems, type GridItem } from "../wall/layout";
import { settingsAddress } from "./address";
import { announce } from "./announce";
import { arranged, MAX_ROWS, move, resize, sameLayout, scale, type Direction } from "./arrange";
import { lookAt } from "./gaze";
import { useMedia, useWidth } from "./hooks";
import PageLink from "./PageLink";

const ARROWS: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

const STEP = 2;

interface EditorProps {
  server: string;
  cameras: string[];
  settings: Settings;
  onSettings: (settings: Settings) => void;
}

function Editor({ server, cameras, settings, onSettings }: EditorProps) {
  const lock = settings.wall.lockRatio;
  const [box, width] = useWidth(360);
  const hint = useId();
  const [before, setBefore] = useState(settings.layouts[server] ?? null);
  const [layout, setLayout] = useState(() => arranged(cameras, settings.layouts[server]));
  const [past, setPast] = useState<SavedLayout[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clash, setClash] = useState<Settings | null>(null);

  const touch = useMedia("(pointer: coarse)");
  const unsaved = past.length > 0;

  const items = toGridItems(layout.tiles);
  const hidden = layout.hidden.filter((camera) => cameras.includes(camera));
  const picked = items.some((item) => item.i === chosen) ? chosen : null;

  useEffect(() => {
    lookAt(picked === null ? null : document.querySelector(".arrange-cell.is-chosen"));
  }, [picked, layout]);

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
    announce(past.length === 1 ? "Undone. The layout is as saved." : "Undone.");
  };
  const hide = (camera: string) => {
    change(arranged(cameras, hideCamera(layout, camera)));
    announce(`${cameraLabel(camera)} is hidden.`);
  };
  const add = (camera: string) => {
    change(arranged(cameras, showCamera(layout, camera)));
    setChosen(camera);
    announce(`${cameraLabel(camera)} is on the wall.`);
  };
  const tell = (next: GridItem[], camera: string) => {
    const tile = next.find((item) => item.i === camera) as GridItem;
    announce(`${cameraLabel(camera)}: column ${tile.x + 1}, row ${tile.y + 1}, ${tile.w} wide, ${tile.h} tall.`);
  };
  const grow = (camera: string, by: number) => {
    const next = scale(items, camera, by, lock);
    place(next);
    tell(next, camera);
  };

  const onKey = (event: KeyboardEvent, camera: string) => {
    if (saving || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      const cell = event.currentTarget.parentElement;
      (cell?.nextElementSibling ?? cell?.previousElementSibling)?.querySelector("button")?.focus();
      return hide(camera);
    }
    const direction = ARROWS[event.key];
    if (!direction) return;
    event.preventDefault();
    const next = event.shiftKey ? resize(items, camera, direction, lock) : move(items, camera, direction);
    place(next);
    tell(next, camera);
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

  const wide = items.find((item) => item.i === picked)?.w ?? 0;

  return (
    <section aria-label="Layout">
      <p className="arrange-hint" id={hint}>
        {touch ? "Tap a camera, then drag it, or drag its corner to resize." : "Drag a camera to move it, or its corner to resize."}
        <span className="arrange-keys"> On a keyboard, the arrow keys move the chosen camera, Shift and the arrow keys resize it, and Delete hides it.</span>
      </p>
      <div className="arrange" role="group" aria-label="Cameras on the wall" aria-describedby={hint}>
        <div ref={box}>
          {items.length === 0 && <p className="arrange-empty">Every camera is hidden. Show one below to put it on the wall.</p>}
          <GridLayout
            className={lock ? "lock-ratio" : undefined}
            width={width}
            cols={COLUMNS}
            rowHeight={rowHeight(width)}
            margin={[GAP, GAP * ROW_RATIO]}
            containerPadding={[GAP, GAP]}
            layout={items.map((item) => ({ ...item, maxH: MAX_ROWS, ...(touch && item.i !== picked && { isDraggable: false, isResizable: false }) }))}
            compactType="vertical"
            isDraggable={!saving}
            isResizable={!saving}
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
                  <span>{cameraLabel(camera)}</span>
                </button>
              </div>
            ))}
          </GridLayout>
        </div>
      </div>
      {hidden.length > 0 && (
        <div className="arrange-hidden" role="group" aria-label="Hidden cameras">
          <p>Hidden</p>
          {hidden.map((camera) => (
            <button key={camera} type="button" className="browser-button" disabled={saving} onClick={() => add(camera)}>
              Show {cameraLabel(camera)}
            </button>
          ))}
        </div>
      )}
      <div className={`arrange-bar${picked || unsaved || error || saved ? " is-needed" : ""}`}>
        <div className="arrange-chosen" role="group" aria-label="Chosen camera">
          <p>{picked ? cameraLabel(picked) : <span className="muted">No camera chosen</span>}</p>
          <button type="button" className="browser-button is-square" aria-label="Smaller" disabled={!picked || saving || wide <= STEP} onClick={() => picked && grow(picked, -STEP)}>
            <span aria-hidden="true">−</span>
          </button>
          <button type="button" className="browser-button is-square" aria-label="Larger" disabled={!picked || saving || wide >= COLUMNS} onClick={() => picked && grow(picked, STEP)}>
            <span aria-hidden="true">+</span>
          </button>
          <button type="button" className="browser-button" disabled={!picked || saving} onClick={() => picked && hide(picked)}>
            Hide
          </button>
        </div>
        <div className="arrange-save">
          {error && (
            <p className="test-failed" role="alert">
              {error}
            </p>
          )}
          <p className="arrange-state" role="status">
            {saved && !unsaved ? <span className="is-saved">Saved. The wall has the new layout.</span> : unsaved ? "Unsaved. The wall still has its old layout." : <span className="muted">As it is on the wall now.</span>}
          </p>
          <button type="button" className="browser-button" disabled={!unsaved || saving} onClick={undo}>
            Undo
          </button>
          <button type="button" className={`browser-button${unsaved ? " is-primary" : ""}`} disabled={!unsaved || saving} onClick={() => void save(before)}>
            {saving ? "Saving…" : "Save to wall"}
          </button>
        </div>
      </div>
      <LeaveGuard unsaved={unsaved}>Your changes to the layout have not been saved to the wall, and will be lost.</LeaveGuard>
      {clash && (
        <Dialog title="The wall has changed" className="ask-dialog" onClose={() => setClash(null)}>
          <p>Its layout was changed after you opened this page. Saving yours replaces it.</p>
          <div className="dialog-foot">
            <button type="button" data-autofocus onClick={() => takeWall(clash)}>
              Use the wall’s layout
            </button>
            <button type="button" className="primary" onClick={() => void save(clash.layouts[server] ?? null)}>
              Replace it
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function Display({ settings, onSettings }: { settings: Settings; onSettings: (settings: Settings) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (apply: (now: Settings) => Promise<Settings>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSettings(await apply(await getSettings()));
    } catch (failure) {
      setError(message(failure));
    }
    setBusy(false);
  };
  const option = (id: string, label: string, hint: string, checked: boolean, apply: (now: Settings, on: boolean) => Promise<Settings>) => (
    <div className="field-check">
      <input
        id={id}
        type="checkbox"
        aria-describedby={`${id}-hint`}
        checked={checked}
        onChange={(event) => {
          const on = event.target.checked;
          void change((now) => apply(now, on));
        }}
      />
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <span id={`${id}-hint`} className="field-hint">
        {hint}
      </span>
    </div>
  );
  const wall = (key: "dynamicWall" | "lockRatio" | "fitToWindow", label: string, hint: string) =>
    option(`wall-${key}`, label, hint, settings.wall[key], async (now, on) => {
      const next: WallOptions = { ...now.wall, [key]: on };
      await saveWallOptions(next);
      return { ...now, wall: next };
    });

  return (
    <section className="arrange-display" aria-labelledby="wall-display" aria-busy={busy}>
      <h2 id="wall-display">Display</h2>
      <p className="arrange-hint">These change the wall straight away.</p>
      {wall("dynamicWall", "Dynamic wall", settings.mqtt.enabled ? "Cameras that see something grow." : "Cameras that see something grow. Needs Home Assistant, in Settings.")}
      {wall("lockRatio", "Keep tiles 16:9", "Every camera keeps the shape of its picture.")}
      {wall("fitToWindow", "Fit to window", "Shrinks the wall until every camera is in view.")}
      {option("wall-full-screen", "Full screen", "Hides everything else on Ruru’s screen.", settings.fullScreen, async (now, fullScreen) => {
        await setFullScreen(fullScreen);
        return { ...now, fullScreen };
      })}
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      <p className="arrange-hint">
        More are in <PageLink to={settingsAddress("appearance")}>Appearance</PageLink>.
      </p>
    </section>
  );
}

interface WallPageProps {
  settings: Settings;
  cameras: string[] | null | undefined;
  onSettings: (settings: Settings) => void;
  onRetry: () => void;
}

export default function WallPage({ settings, cameras, onSettings, onRetry }: WallPageProps) {
  const server = settings.frigateUrl;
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
