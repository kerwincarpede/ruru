import type { ReactNode } from "react";
import Icon, { type IconName } from "../../ui/Icon";
import { usePlaying, type Player } from "./player";
import type { Room } from "./room";
import { waited, type TimeMap } from "./time";
import { within } from "./scene";
import type { Line } from "./reading";

const JUST = 0.001;

interface LitProps {
  player: Player;
  lit: number[];
  busy?: [number, number][];
  open?: boolean;
  children: (state: string) => ReactNode;
}

export function Lit({ player, lit, busy, open = false, children }: LitProps) {
  const state = usePlaying(player, ({ play, total }) => {
    if (lit.length === 0 || play < lit[0] - JUST) return "";
    return (busy && within(busy, play)) || (open && play >= total - 1.6) ? " is-on is-now" : " is-on";
  });
  return children(state);
}

const share = (play: number, total: number) => `${((play / total) * 100).toFixed(2)}%`;

interface MarkProps {
  map: TimeMap;
  at: number;
  to?: number;
  kind: string;
  icon?: IconName;
  title?: string;
  children?: ReactNode;
}

export function Mark({ map, at, to, kind, icon, title, children }: MarkProps) {
  return (
    <span className={`activity-mark is-${kind}`} title={title} style={{ left: share(at, map.total), width: to === undefined ? undefined : `calc(${share(to - at, map.total)} - 2px)` }}>
      {icon && <Icon name={icon} />}
      {children}
    </span>
  );
}

const LEGIBLE = 34;

export function Waits({ map, room }: { map: TimeMap; room: Room }) {
  const width = room.width * (room.layout === "phone" ? 0.92 : 0.6);
  return map.folds.map(({ from, to, wait }) => (
    <span key={from} className="activity-wait number" style={{ left: share(from, map.total), width: share(to - from, map.total) }} title={`Nothing for ${waited(wait)}`}>
      {((to - from) / map.total) * width >= LEGIBLE * room.scale && <span>{waited(wait)}</span>}
    </span>
  ));
}

export function Reading({ label, lines }: { label: string; lines: Line[] }) {
  return (
    <ol className="visually-hidden" aria-label={label}>
      {lines.map(({ time, text }, index) => (
        <li key={index}>
          {time && `${time} `}
          {text}
        </li>
      ))}
    </ol>
  );
}
