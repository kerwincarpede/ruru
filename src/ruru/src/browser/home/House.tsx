import Icon from "../../ui/Icon";
import { settingsAddress } from "../address";
import type { Row } from "../health";
import PageLink from "../PageLink";
import type { House as HouseData, HouseTile } from "./house";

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

export default function House({ house }: { house: HouseData }) {
  return (
    <section className="home-house" aria-label="Status">
      <ul className="home-tiles">
        {house.tiles.map((tile) => (
          <Tile key={tile.key} tile={tile} />
        ))}
      </ul>
    </section>
  );
}

export function Problems({ house, off }: { house: HouseData; off: boolean }) {
  const lines: Row[] = [...house.problems];
  if (off) lines.push({ name: "The security agent is off", value: "", to: settingsAddress("security-agent") });
  if (lines.length === 0) return null;
  return (
    <ul className="home-problems" aria-label="Problems">
      {lines.map(({ name, value, to }) => {
        const said = (
          <>
            <Icon name="warning" />
            <span>
              <b>{name}</b> {value}
            </span>
          </>
        );
        return (
          <li key={`${name} ${value}`}>
            {to ? (
              <PageLink to={to} className="home-problem">
                {said}
                <Icon name="chevron-right" />
              </PageLink>
            ) : (
              <div className="home-problem">{said}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
