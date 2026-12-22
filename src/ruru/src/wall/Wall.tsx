import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "./wall.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import GridLayout from "react-grid-layout";
import type { Camera } from "../app/frigate";
import type { Activity, ActivityStyle, SavedLayout } from "../app/api";
import { heroItems, spanWidth, type WallSize } from "./dynamic";
import type { DynamicView } from "./heroes";
import { COLUMNS, GAP, ROW_RATIO, fitWidth, fromGridItems, gridHeight, gridRows, hideCamera, rowHeight, toGridItems, wallPlacements, type GridItem } from "./layout";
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

export default function Wall({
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
  reconnects = {},
  onAutomatic,
  onProblem,
  onPlaying,
  onReconnecting,
  onLayout,
  dynamic,
  heroSlots = [],
  onSize,
}: WallProps) {
  const [box, size] = useSize();
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => onSize?.(size), [size, onSize]);
  const names = useMemo(() => cameras.map((camera) => camera.name), [cameras]);
  const items = useMemo(() => toGridItems(wallPlacements(names, layout)), [names, layout]);
  const byName = useMemo(() => new Map(cameras.map((camera) => [camera.name, camera])), [cameras]);
  const hidden = layout?.hidden ?? [];
  const open = maximised && items.some((item) => item.i === maximised) ? maximised : null;
  const view = !open && !editing ? dynamic : undefined;
  const heroes = view?.kind === "heroes" || view?.kind === "takeover" ? (view.heroes.length ? view.heroes : null) : null;
  const moved = useMemo(() => (heroes ? heroItems(items, heroSlots, heroes, size) : null), [heroes, items, heroSlots, size]);
  const shown = moved ?? items;
  const takeover = view?.kind === "takeover" && items.some((item) => item.i === view.camera) ? view.camera : null;
  const full = open ?? takeover;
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
      if (event.key === "Escape") onMaximise?.(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onMaximise]);

  const save = (next: GridItem[]) => onLayout(fromGridItems(next, hidden, layout));
  const choiceFor = (camera: Camera) => layout?.tiles.find((tile) => tile.camera === camera.name)?.stream;

  return (
    <div ref={box} className={`wall activity-${activityStyle}${editing ? " is-editing" : ""}${moved ? " is-dynamic" : ""}`}>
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
          layout={shown}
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
            const enlarged = full ? item.i === full : hero;
            const cell = ["wall-cell", item.i === full && "is-maximised", item.i === takeover && "is-takeover", hero && "is-hero", seen?.motion && "has-motion", seen?.review === "alert" && "is-alert"].filter(Boolean).join(" ");
            return (
              <div key={item.i} className={cell}>
                <Tile
                  base={base}
                  camera={camera}
                  choice={choiceFor(camera)}
                  preferMain={mainWhenEnlarged && enlarged}
                  live={live}
                  maximised={item.i === full}
                  takeover={item.i === takeover}
                  savedWidth={Math.max(0, spanWidth(overviewWidth, item.w))}
                  reconnect={reconnects[camera.name] ?? 0}
                  refresh={refresh}
                  editing={editing}
                  streamInfo={streamInfo}
                  activity={activity?.[camera.name]}
                  onOpen={() => onMaximise?.(item.i === open ? null : camera.name)}
                  onHide={() => onLayout(hideCamera(fromGridItems(items, hidden, layout), camera.name))}
                  onAutomatic={onAutomatic && ((stream) => onAutomatic(camera.name, stream))}
                  onProblem={onProblem && ((problem, playing) => onProblem(camera.name, problem, playing))}
                  onPlaying={onPlaying && (() => onPlaying(camera.name))}
                  onReconnecting={onReconnecting && ((reconnecting) => onReconnecting(camera.name, reconnecting))}
                />
              </div>
            );
          })}
        </GridLayout>
      </div>
    </div>
  );
}
