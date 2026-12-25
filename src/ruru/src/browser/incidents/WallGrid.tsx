import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cameraLabel } from "../../app/frigate";
import Name from "../../ui/Name";
import { arrange, WIDE, type Room } from "./arrange";
import type { Piece, Tile } from "./reel";

interface WallGridProps {
  tiles: Tile[];
  large: string | null;
  onLarge: (camera: string | null) => void;
  onAlone?: () => void;
  about?: (piece: Piece) => ReactNode;
  children: (tile: Tile) => ReactNode;
}

function useShapes() {
  const [size, setSize] = useState<Room>({ width: 0, height: 0 });
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = grid.current;
    if (!box) return;
    const fit = () => setSize({ width: box.clientWidth, height: box.clientHeight });
    fit();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    sizes?.observe(box);
    const listening = new AbortController();
    const measure = ({ target }: Event) => {
      if (!(target instanceof HTMLVideoElement) || !target.videoWidth || !target.videoHeight) return;
      const camera = target.closest<HTMLElement>("[data-camera]")?.dataset.camera;
      const ratio = target.videoWidth / target.videoHeight;
      if (camera !== undefined) setRatios((now) => (now[camera] === ratio ? now : { ...now, [camera]: ratio }));
    };
    for (const name of ["loadedmetadata", "resize"]) box.addEventListener(name, measure, { capture: true, signal: listening.signal });
    return () => {
      sizes?.disconnect();
      listening.abort();
    };
  }, []);
  return { grid, size, ratios };
}

function usePlaces(shapes: string, room: Room, large: number) {
  return useMemo(() => (shapes ? arrange(shapes.split(" ").map(Number), room, large) : []), [shapes, room, large]);
}

export default function WallGrid({ tiles, large, onLarge, onAlone, about, children }: WallGridProps) {
  const { grid, size, ratios } = useShapes();
  const shown = tiles.filter(({ on }) => on).map(({ piece }) => piece);
  const count = shown.length;
  const shapes = shown.map(({ camera }) => ratios[camera] ?? WIDE).join(" ");
  const first = shown.findIndex(({ camera }) => camera === large);
  const places = usePlaces(shapes, size, first);
  return (
    <div ref={grid} className="clipwall-grid">
      {tiles.map((tile) => {
        const { camera, key } = tile.piece;
        const name = cameraLabel(camera);
        return (
          <div key={key} className="clipwall-tile" data-camera={camera} hidden={!tile.on} style={tile.on ? places[shown.indexOf(tile.piece)] : undefined}>
            {children(tile)}
            {count > 1 && <button type="button" className="clipwall-press" aria-label={`${name} larger`} aria-pressed={camera === large} title={camera === large ? "Show all the same size" : `Make ${name} larger`} onClick={() => onLarge(camera === large ? null : camera)} />}
            {count === 1 && onAlone && <div className="clipwall-press" onClick={onAlone} />}
            {(count > 1 || about) && (
              <div className="clipwall-what">
                <Name>{name}</Name>
                {about?.(tile.piece)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
