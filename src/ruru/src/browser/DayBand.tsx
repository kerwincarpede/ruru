import type { IncidentItem } from "../app/api";
import { incidentAddress } from "./address";
import { CARD, cards, DAY, lastDay } from "./bands";
import { useWidth } from "./hooks";
import { waits } from "./incidentData";
import { Picture } from "./IncidentRow";
import Mark from "./Mark";
import PageLink from "./PageLink";
import { clock, dayName } from "../app/times";

const HOUR = 60 * 60;
const WIDE = 700;
const textScale = () => (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;

function hours(from: number, to: number, width: number, x: (at: number) => number) {
  const scale = textScale();
  const room = width / scale;
  const step = room < 250 ? 12 : room < 500 ? 6 : room < 1000 ? 3 : 2;
  const found = [];
  for (let at = Math.ceil(from / HOUR) * HOUR; at <= to; at += HOUR) {
    const hour = new Date(at * 1000).getHours();
    const left = x(at);
    const named = hour % step === 0 && left > 20 * scale && left < width - 50 * scale;
    const day = hour === 0;
    found.push({ at, left, day, label: named ? `${day && room >= 500 ? `${dayName(at, to)} ` : ""}${clock(at)}` : "" });
  }
  return found;
}

export default function DayBand({ items, now, lit }: { items: IncidentItem[]; now: number; lit: string | null }) {
  const [box, width] = useWidth(1000);
  const from = now - DAY;
  const x = (at: number) => Math.min(1, Math.max(0, (at - from) / DAY)) * width;
  const shown = lastDay(items, now);
  const wide = width > WIDE;
  const hung = wide ? cards(shown, width, x) : [];
  return (
    <div className="band" ref={box}>
      {hung.length > 0 && (
        <>
          <div className="band-cards">
            {hung.map(({ item, left }) => (
              <PageLink key={item.id} to={incidentAddress(item.id)} incident={item.id} className={`band-card${waits(item) ? " is-open" : ""}${lit === item.id ? " is-lit" : ""}`} style={{ left }}>
                <Picture item={item} className="band-picture" />
                <b>{clock(item.started)}</b> <span>{item.title}</span>
              </PageLink>
            ))}
          </div>
          <svg className="band-stems" width={width} height="26" aria-hidden="true">
            {hung.map(({ item, left, at }) => {
              const middle = left + CARD / 2;
              return <path key={item.id} className={lit === item.id ? "is-lit" : undefined} d={`M${middle} 0 C${middle} 16 ${at} 8 ${at} 26`} />;
            })}
          </svg>
        </>
      )}
      <div className="band-rail">
        {hours(from, now, width, x).map(({ at, left, day, label }) => (
          <span key={at} className={`band-hour${day ? " is-day" : ""}`} style={{ left }}>
            {label && <span>{label}</span>}
          </span>
        ))}
        {shown.map((item) => (
          <Mark key={item.id} item={item} lit={lit === item.id} still={!wide} at={`${Math.min(x(item.started), width - 9)}px`} length={`${x(item.ended ?? now) - x(item.started)}px`} />
        ))}
        <span className="band-now">Now</span>
      </div>
    </div>
  );
}
