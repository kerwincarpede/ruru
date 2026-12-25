import { useMemo } from "react";
import Owl from "../app/Owl";
import Icon, { type IconName } from "../ui/Icon";
import Menu from "../ui/Menu";
import { useDrag } from "../ui/useDrag";
import { useAccess } from "./access";
import { HOME, INCIDENTS, SETTINGS, WALL, type Page } from "./address";
import { openPath } from "./history";
import { useLayout } from "./layout";
import PageLink from "./PageLink";

const MOST = 9;

interface ItemProps {
  to: string;
  icon: IconName;
  title: string;
  current?: boolean;
  count?: number;
  letter?: string;
}

function Item({ to, icon, title, current = false, count = 0, letter }: ItemProps) {
  return (
    <PageLink to={to} className="rail-item" current={current ? "page" : undefined}>
      <Icon name={icon} />
      {title}
      {count > 0 && (
        <span className="rail-count number">
          <span aria-hidden="true">{count > MOST ? `${MOST}+` : count}</span>
          <span className="visually-hidden">{`, ${count} to check`}</span>
        </span>
      )}
      {letter && <kbd aria-hidden="true">{letter}</kbd>}
    </PageLink>
  );
}

interface RailProps {
  agent: boolean;
  name?: string;
  page: Page;
  incidents?: string;
  activity: string;
  unchecked: number;
  alarm: boolean;
  onPull: (by: number | null) => void;
  onSignOut: () => void;
}

export default function Rail({ agent, name, page, incidents = INCIDENTS, activity, unchecked, alarm, onPull, onSignOut }: RailProps) {
  const admin = useAccess() === "admin";
  const { rail } = useLayout();
  const pullable = agent && rail === "bottom";
  const onIncidents = page === "incidents" || page === "grid";
  const drag = useDrag({ way: "up", onDrag: onPull, onDone: () => openPath(activity) });
  const account = useMemo(() => [{ label: "Sign out", icon: "user" as const, onSelect: onSignOut }], [onSignOut]);
  return (
    <nav className={["rail", pullable && "can-pull", alarm && "is-alarmed"].filter(Boolean).join(" ")} aria-label="Ruru" {...(pullable ? drag : undefined)}>
      <PageLink extra to={admin ? HOME : INCIDENTS} className="rail-owl">
        <Owl mood="scanning" />
      </PageLink>
      {admin && <Item to={HOME} icon="home" title="Home" current={page === "home"} />}
      {(agent || onIncidents) && <Item to={incidents} icon="siren" title="Incidents" current={onIncidents} count={unchecked} />}
      {agent && <Item to={activity} icon="activity" title="Activity" letter="A" />}
      {admin && <Item to={WALL} icon="wall" title="Wall" current={page === "wall"} />}
      <span className="rail-space" />
      {admin ? (
        <Item to={SETTINGS} icon="settings" title="Settings" />
      ) : (
        <Menu label={`Signed in as ${name}`} items={account} className="rail-item">
          <Icon name="user" />
          <span className="rail-name">{name}</span>
        </Menu>
      )}
    </nav>
  );
}
