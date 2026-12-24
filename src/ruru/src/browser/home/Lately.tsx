import type { IncidentItem } from "../../app/api";
import Icon from "../../ui/Icon";
import { GRID } from "../address";
import Tile from "../grid/Tile";
import { useHeight, useMedia } from "../hooks";
import { useLayout } from "../layout";
import PageLink from "../PageLink";
import { rowsIn } from "./rows";

export default function Lately({ items, now }: { items: IncidentItem[]; now: number }) {
  const { layout } = useLayout();
  const [box, height] = useHeight(0);
  const wide = useMedia("(min-width: 1700px)");
  const wider = useMedia("(min-width: 2200px)");
  const beside = layout === "desk" || layout === "side";
  const { rows, tall } = rowsIn(height, items.length, wider ? 148.5 : wide ? 110 : layout === "side" ? 84 : 92);
  const listed = beside ? items.slice(0, rows) : items;
  return (
    <section className="home-lately" aria-labelledby="lately">
      <header>
        <h2 id="lately">Lately</h2>
        <PageLink to={GRID} className="home-more">
          See all
          <Icon name="chevron-right" />
        </PageLink>
      </header>
      <div ref={box as React.RefObject<HTMLDivElement | null>} className="home-lately-room">
        <ul className="home-row" style={beside ? { gridTemplateRows: tall ? `repeat(${rows}, ${tall}px)` : `repeat(${rows}, minmax(0, 1fr))` } : undefined}>
          {listed.map((item) => (
            <li key={item.id}>
              <Tile item={item} now={now} bare />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
