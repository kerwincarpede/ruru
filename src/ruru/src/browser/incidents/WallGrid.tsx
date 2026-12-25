import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cameraLabel } from "../../app/frigate";
import Name from "../../ui/Name";
import { columnsFor, type Piece, type Tile } from "./reel";

const SIDE_BY_SIDE = 1.2;

interface WallGridProps {
  tiles: Tile[];
  large: string | null;
  onLarge: (camera: string | null) => void;
  onAlone?: () => void;
  about?: (piece: Piece) => ReactNode;
  children: (tile: Tile) => ReactNode;
}

export default function WallGrid({ tiles, large, onLarge, onAlone, about, children }: WallGridProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = grid.current;
    if (!box) return;
    const fit = () => setSize({ width: box.clientWidth, height: box.clientHeight });
    fit();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    sizes?.observe(box);
    return () => sizes?.disconnect();
  }, []);
  const count = tiles.filter(({ on }) => on).length;
  const beside = size.width >= size.height * SIDE_BY_SIDE;
  const layout = { "--clipwall-columns": columnsFor(count, size), "--clipwall-others": count - 1 } as CSSProperties;
  return (
    <div ref={grid} className={["clipwall-grid", large && (beside ? "is-beside" : "is-above")].filter(Boolean).join(" ")} style={layout}>
      {tiles.map((tile) => {
        const { camera, key } = tile.piece;
        const name = cameraLabel(camera);
        return (
          <div key={key} className={camera === large ? "clipwall-tile is-large" : "clipwall-tile"} hidden={!tile.on}>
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
