import Icon from "../../ui/Icon";
import Name from "../../ui/Name";
import { settingsAddress, WALL } from "../address";
import type { Row } from "../health";
import PageLink from "../PageLink";
import type { House as HouseData, HouseTile } from "./house";

const CAMERAS = 3;

function Tile({ tile: { icon, value, about, to, wrong = false } }: { tile: HouseTile }) {
  const className = wrong ? "home-tile is-wrong" : "home-tile";
  const inside = (
    <>
      <span className="home-tile-icon">
        <Icon name={icon} />
      </span>
      <span className="home-tile-words">
        <b>{value}</b>
        <span className="number">{about}</span>
      </span>
    </>
  );
  return (
    <li>
      {to ? (
        <PageLink to={to} className={className}>
          {inside}
        </PageLink>
      ) : (
        <div className={className}>{inside}</div>
      )}
    </li>
  );
}

function Cameras({ rows }: { rows: Row[] }) {
  const more = rows.length - CAMERAS;
  return (
    <ul className="home-cameras" aria-label="Cameras">
      {rows.slice(0, CAMERAS).map(({ name, value }) => (
        <li key={name}>
          <Name oneLine>{name.replace(/ camera$/, "")}</Name>
          <span>{value}</span>
        </li>
      ))}
      {more > 0 && (
        <li>
          <PageLink to={WALL}>{more} more</PageLink>
        </li>
      )}
    </ul>
  );
}

export default function House({ house }: { house: HouseData }) {
  return (
    <section className="home-house" aria-label="Status">
      <ul className="home-tiles">
        {house.tiles.map((tile) => (
          <Tile key={tile.key} tile={tile} />
        ))}
      </ul>
      {house.cameras.length > 0 && <Cameras rows={house.cameras} />}
    </section>
  );
}

export function Problems({ house, off }: { house: HouseData; off: boolean }) {
  const lines = house.problems.map(({ name, value, to = "" }) => ({ name, value, to, tiled: false }));
  const lost = house.cameras.filter(({ problem }) => problem);
  if (lost.length > 0) lines.push({ name: lost.length === 1 ? lost[0].name : `${lost.length} cameras`, value: "Not playing", to: WALL, tiled: true });
  if (off) lines.push({ name: "The security agent is off", value: "", to: settingsAddress("security-agent"), tiled: false });
  if (lines.length === 0) return null;
  return (
    <ul className="home-problems" aria-label="Problems">
      {lines.map(({ name, value, to, tiled }) => (
        <li key={name} className={tiled ? "is-tiled" : undefined}>
          <PageLink to={to} className="home-problem">
            <Icon name="warning" />
            <span>
              <b>{name}</b> {value}
            </span>
            <Icon name="chevron-right" />
          </PageLink>
        </li>
      ))}
    </ul>
  );
}
