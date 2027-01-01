import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "./wall.css";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import GridLayout from "react-grid-layout";
import type { Camera } from "../app/frigate";
import type { Activity, ActivityStyle, CameraActivity, SavedLayout } from "../app/api";
import { heroItems, spanWidth, type WallSize } from "./dynamic";
import type { DynamicView } from "./heroes";
import { COLUMNS, GAP, MOST_ROWS, ROW_RATIO, compactItems, fitWidth, fromGridItems, gridHeight, gridRows, hideCamera, rowHeight, toGridItems, wallPlacements, type GridItem } from "./layout";
import { useLasting } from "../app/useLasting";
import { modalOpen } from "../ui/useModal";
import type { StreamKind } from "./streams";
import Tile from "./Tile";

interface WallProps {
  base: string;
  cameras: Camera[];
  layout: SavedLayout | undefined;
  live: boolean;
  editing: boolean;
  lockRatio?: boolean;
  fitToWindow?: boolean;
  mainWhenEnlarged?: boolean;
  streamInfo?: boolean;
  activity?: Activity;
  activityStyle?: ActivityStyle;
  refresh: number;
  maximised?: string | null;
  onMaximise?: (camera: string | null) => void;
  reconnects?: Record<string, number>;
  onAutomatic?: (camera: string, stream: StreamKind) => void;
  onProblem?: (camera: string, problem: boolean, playing: boolean) => void;
  onPlaying?: (camera: string) => void;
  onReconnecting?: (camera: string, reconnecting: boolean) => void;
  onLayout: (layout: SavedLayout) => void;
  dynamic?: DynamicView;
  heroSlots?: string[];
  onSize?: (size: WallSize) => void;
}

function useSize() {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [box, size] as const;
}

export const REST_AFTER_MS = 2000;
export const UNCOVER_MS = 250;
const SEEN_MARGIN = "-1px";
const NONE: ReadonlySet<string> = new Set();

function useOutOfView(box: RefObject<HTMLElement | null>, names: string[]): ReadonlySet<string> {
  const [out, setOut] = useState(NONE);
  useEffect(() => {
    const wall = box.current;
    if (!wall || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      setOut((now) => {
        const next = new Set([...now].filter((name) => names.includes(name)));
        for (const entry of entries) {
          const name = (entry.target as HTMLElement).dataset.cell ?? "";
          if (entry.isIntersecting) next.delete(name);
          else next.add(name);
        }
        return next.size === now.size && [...next].every((name) => now.has(name)) ? now : next;
      });
    }, { root: wall, rootMargin: SEEN_MARGIN });
    wall.querySelectorAll("[data-cell]").forEach((cell) => observer.observe(cell));
    return () => observer.disconnect();
  }, [box, names]);
  return out;
}

interface Enlarged {
  camera: string;
  takeover: boolean;
}

function useUncover(wanted: Enlarged | null): Enlarged | null {
  const [shown, setShown] = useState(wanted);
  const rested = useLasting(shown !== null, REST_AFTER_MS);
  const same = wanted?.camera === shown?.camera && wanted?.takeover === shown?.takeover;
  if (!same && !rested) setShown(wanted);
  const wantedCamera = wanted?.camera;
  const takeover = wanted?.takeover ?? false;
  useEffect(() => {
    if (same) return;
    const timer = setTimeout(() => setShown(wantedCamera === undefined ? null : { camera: wantedCamera, takeover }), UNCOVER_MS);
    return () => clearTimeout(timer);
  }, [same, wantedCamera, takeover]);
  return same || !rested ? wanted : shown;
}

interface WallTileProps {
  base: string;
  camera: Camera;
  choice?: StreamKind;
  preferMain: boolean;
  live: boolean;
  maximised: boolean;
  takeover: boolean;
  unseen: boolean;
  savedWidth: number;
  reconnect: number;
  refresh: number;
  editing: boolean;
  streamInfo: boolean;
  activity?: CameraActivity;
  onOpen: (camera: string) => void;
  onHide: (camera: string) => void;
  onAutomatic?: (camera: string, stream: StreamKind) => void;
  onProblem?: (camera: string, problem: boolean, playing: boolean) => void;
  onPlaying?: (camera: string) => void;
  onReconnecting?: (camera: string, reconnecting: boolean) => void;
}

const WallTile = memo(function WallTile({ camera, unseen, onOpen, onHide, onAutomatic, onProblem, onPlaying, onReconnecting, ...tile }: WallTileProps) {
  const { name } = camera;
  const open = useCallback(() => onOpen(name), [onOpen, name]);
  const hide = useCallback(() => onHide(name), [onHide, name]);
  const automatic = useCallback((stream: StreamKind) => onAutomatic?.(name, stream), [onAutomatic, name]);
  const problem = useCallback((now: boolean, playing: boolean) => onProblem?.(name, now, playing), [onProblem, name]);
  const playing = useCallback(() => onPlaying?.(name), [onPlaying, name]);
  const reconnecting = useCallback((now: boolean) => onReconnecting?.(name, now), [onReconnecting, name]);
  const resting = useLasting(unseen, REST_AFTER_MS);
  return (
    <Tile
      {...tile}
      resting={resting}
      camera={camera}
      onOpen={open}
      onHide={hide}
      onAutomatic={automatic}
      onProblem={problem}
      onPlaying={playing}
      onReconnecting={reconnecting}
    />
  );
});

const NO_RECONNECTS: Record<string, number> = {};
const NO_SLOTS: string[] = [];

export default memo(function Wall({
  base,
  cameras,
  layout,
  live,
  editing,
  lockRatio = true,
  fitToWindow = false,
  mainWhenEnlarged = true,
  streamInfo = false,
  activity,
  activityStyle = "ring",
  refresh,
  maximised = null,
  onMaximise,
  reconnects = NO_RECONNECTS,
  onAutomatic,
  onProblem,
  onPlaying,
  onReconnecting,
  onLayout,
  dynamic,
  heroSlots = NO_SLOTS,
  onSize,
}: WallProps) {
  const [box, size] = useSize();
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => onSize?.(size), [size, onSize]);
  const names = useMemo(() => cameras.map((camera) => camera.name), [cameras]);
  const items = useMemo(() => compactItems(toGridItems(wallPlacements(names, layout))), [names, layout]);
  const wallNames = useMemo(() => items.map((item) => item.i), [items]);
  const outOfView = useOutOfView(box, wallNames);
  const byName = useMemo(() => new Map(cameras.map((camera) => [camera.name, camera])), [cameras]);
  const hidden = layout?.hidden ?? [];
  const onWall = (camera: string) => items.some((item) => item.i === camera);
  const chosen = maximised && onWall(maximised) ? maximised : null;
  const takenOver = !chosen && !editing && dynamic?.kind === "takeover" && onWall(dynamic.camera) ? dynamic.camera : null;
  const wanted = chosen ?? takenOver;
  const enlarged = useUncover(wanted === null ? null : { camera: wanted, takeover: chosen === null });
  const full = enlarged && onWall(enlarged.camera) ? enlarged.camera : null;
  const open = enlarged?.takeover ? null : full;
  const takeover = enlarged?.takeover ? full : null;
  const uncovering = full !== wanted;
  const view = !open && !editing ? dynamic : undefined;
  const heroes = view?.kind === "heroes" || view?.kind === "takeover" ? (view.heroes.length ? view.heroes : null) : null;
  const moved = useMemo(() => (heroes ? heroItems(items, heroSlots, heroes, size) : null), [heroes, items, heroSlots, size]);
  const shown = moved ?? items;
  const placed = useMemo(() => (editing ? shown.map((item) => ({ ...item, maxH: MOST_ROWS })) : shown), [editing, shown]);
  const overviewWidth = fitToWindow ? fitWidth(size.width, size.height, gridRows(items)) : size.width;
  const overviewHeight = gridHeight(overviewWidth, gridRows(items));
  const rows = gridRows(shown);
  const width = moved ? fitWidth(size.width, size.height, rows) : overviewWidth;

  useLayoutEffect(() => {
    const wall = box.current;
    const layoutGrid = grid.current;
    const cell = takeover && layoutGrid?.querySelector<HTMLElement>(".wall-cell.is-takeover");
    if (!wall || !layoutGrid || !cell) return;
    const coverWall = () => {
      const viewport = wall.getBoundingClientRect();
      const origin = layoutGrid.getBoundingClientRect();
      cell.style.setProperty("--takeover-left", `${viewport.left + wall.clientLeft - origin.left}px`);
      cell.style.setProperty("--takeover-top", `${viewport.top + wall.clientTop - origin.top}px`);
      cell.style.setProperty("--takeover-width", `${wall.clientWidth}px`);
      cell.style.setProperty("--takeover-height", `${wall.clientHeight}px`);
    };
    coverWall();
    wall.addEventListener("scroll", coverWall);
    window.addEventListener("resize", coverWall);
    return () => {
      wall.removeEventListener("scroll", coverWall);
      window.removeEventListener("resize", coverWall);
      for (const name of ["left", "top", "width", "height"]) {
        cell.style.removeProperty(`--takeover-${name}`);
      }
    };
  }, [box, items, overviewWidth, rows, size, takeover, width]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || modalOpen() || document.querySelector('[role="menu"]')) return;
      onMaximise?.(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onMaximise]);

  const save = (next: GridItem[]) => onLayout(fromGridItems(next, hidden, layout));
  const latest = useRef({ open, items, hidden, layout, onLayout, onMaximise });
  useLayoutEffect(() => {
    latest.current = { open, items, hidden, layout, onLayout, onMaximise };
  });
  const openTile = useCallback((camera: string) => {
    const now = latest.current;
    now.onMaximise?.(camera === now.open ? null : camera);
  }, []);
  const hideTile = useCallback((camera: string) => {
    const now = latest.current;
    now.onLayout(hideCamera(fromGridItems(now.items, now.hidden, now.layout), camera));
  }, []);
  const choiceFor = (camera: Camera) => layout?.tiles.find((tile) => tile.camera === camera.name)?.stream;

  return (
    <div ref={box} className={`wall activity-${activityStyle}${editing ? " is-editing" : ""}${moved ? " is-dynamic" : ""}${full ? " is-covered" : ""}`}>
      <div className="wall-fit" style={{ width: overviewWidth, height: overviewHeight }}>
        <GridLayout
          innerRef={grid}
          style={{ width }}
          className={lockRatio ? "wall-grid lock-ratio" : "wall-grid"}
          width={width}
          cols={COLUMNS}
          rowHeight={rowHeight(width)}
          margin={[GAP, GAP * ROW_RATIO]}
          containerPadding={[GAP, GAP]}
          layout={placed}
          compactType={moved ? null : "vertical"}
          useCSSTransforms={false}
          isDraggable={editing && !open}
          isResizable={editing && !open}
          draggableCancel=".tile-hide"
          onDragStop={save}
          onResize={(_items, _old, tile, placeholder) => {
            if (!lockRatio) return;
            tile.h = tile.w;
            if (placeholder) placeholder.h = tile.h;
          }}
          onResizeStop={save}
        >
          {items.map((item) => {
            const camera = byName.get(item.i) as Camera;
            const seen = activity?.[camera.name];
            const hero = Boolean(moved && heroes?.includes(item.i));
            const large = full ? item.i === full : hero;
            const cell = ["wall-cell", item.i === full && "is-maximised", item.i === takeover && "is-takeover", full && item.i !== full && !uncovering && "is-covered", hero && "is-hero", seen?.motion && "has-motion", seen?.review === "alert" && "is-alert"].filter(Boolean).join(" ");
            return (
              <div key={item.i} className={cell} data-cell={item.i}>
                <WallTile
                  base={base}
                  camera={camera}
                  choice={choiceFor(camera)}
                  preferMain={mainWhenEnlarged && large}
                  live={live}
                  maximised={item.i === full}
                  takeover={item.i === takeover}
                  unseen={full ? item.i !== full && !uncovering : outOfView.has(item.i)}
                  savedWidth={Math.max(0, spanWidth(overviewWidth, item.w))}
                  reconnect={reconnects[camera.name] ?? 0}
                  refresh={refresh}
                  editing={editing}
                  streamInfo={streamInfo}
                  activity={seen}
                  onOpen={openTile}
                  onHide={hideTile}
                  onAutomatic={onAutomatic}
                  onProblem={onProblem}
                  onPlaying={onPlaying}
                  onReconnecting={onReconnecting}
                />
              </div>
            );
          })}
        </GridLayout>
      </div>
    </div>
  );
});
