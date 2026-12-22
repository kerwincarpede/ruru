import type { CSSProperties } from "react";
import type { IncidentItem } from "../app/api";
import { week, weeks } from "./bands";
import Icon from "./Icon";
import Mark from "./Mark";
import { counted, tally } from "./triage";
import { dayName } from "../app/times";

const HOURS = [0, 6, 12, 18, 24];
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const nameOf = (at: number) => {
  const name = weekday.format(at * 1000);
  return [name.slice(0, 1), name.slice(1)];
};
const share = (part: number) => `${(part * 100).toFixed(3)}%`;
const placed = (at: number) => ({ "--at": share(at) }) as CSSProperties;

interface WeekChartProps {
  items: IncidentItem[];
  shown: Set<string>;
  now: number;
  back: number;
  onBack: (back: number) => void;
  date: string;
  onDate: (date: string) => void;
  lit: string | null;
}

export default function WeekChart({ items, shown, now, back, onBack, date, onDate, lit }: WeekChartProps) {
  const last = weeks(items, now) - 1;
  return (
    <section className={`days${last > 0 ? " has-weeks" : ""}`} aria-label="Days">
      <div className="days-hours" aria-hidden="true">
        {HOURS.map((hour) => (
          <span key={hour} style={placed(hour / 24)}>
            {String(hour).padStart(2, "0")}
          </span>
        ))}
      </div>
      {last > 0 && (
        <button type="button" className="browser-button is-square days-earlier" aria-label="Earlier week" disabled={back >= last} onClick={() => onBack(back + 1)}>
          <Icon name="previous" />
        </button>
      )}
      <div className="days-rows">
        {week(items, back, now).map((day) => {
          const at = (time: number) => (Math.max(time, day.from) - day.from) / (day.to - day.from);
          const chosen = date === day.date;
          const [initial, rest] = nameOf(day.from);
          return (
            <div key={day.date} className={`day-row${chosen ? " is-on" : ""}${date && !chosen ? " is-off" : ""}`}>
              <button type="button" aria-pressed={chosen} aria-label={`${dayName(day.from, now)}, ${day.items.length === 0 ? counted(0, "incident") : tally(day.items)}`} onClick={() => onDate(chosen ? "" : day.date)}>
                <b>
                  {initial}
                  <span>{rest}</span>
                </b>{" "}
                {new Date(day.from * 1000).getDate()}
              </button>
              <div className="day-line">
                {day.items.map((item) => (
                  <Mark key={item.id} item={item} lit={lit === item.id} out={!shown.has(item.id)} at={share(at(item.started))} length={share(Math.min(1, at(item.ended ?? now)) - at(item.started))} />
                ))}
                {now >= day.from && now < day.to && <i className="day-now" style={placed(at(now))} />}
              </div>
            </div>
          );
        })}
      </div>
      {last > 0 && (
        <button type="button" className="browser-button is-square days-later" aria-label="Later week" disabled={back === 0} onClick={() => onBack(back - 1)}>
          <Icon name="next" />
        </button>
      )}
    </section>
  );
}
