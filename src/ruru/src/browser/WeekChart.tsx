import type { CSSProperties } from "react";
import type { IncidentItem } from "../app/api";
import { week, weeks } from "./bands";
import Mark from "./Mark";
import { dayName } from "./times";

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const share = (part: number) => `${(part * 100).toFixed(3)}%`;
const placed = (at: number) => ({ "--at": share(at) }) as CSSProperties;

interface WeekChartProps {
  items: IncidentItem[];
  /** The incidents the filters leave. */
  shown: Set<IncidentItem>;
  now: number;
  /** How many weeks back it shows. */
  back: number;
  onBack: (back: number) => void;
  /** The chosen day, as a date field has it, or empty. */
  date: string;
  onDate: (date: string) => void;
  lit: string | null;
}

/** A week of incidents, a line for each day from midnight to midnight. A day filters the list. */
export default function WeekChart({ items, shown, now, back, onBack, date, onDate, lit }: WeekChartProps) {
  const last = weeks(items, now) - 1;
  return (
    <section className="days" aria-label="Days">
      <div className="days-hours" aria-hidden="true">
        {HOURS.map((hour) => (
          <span key={hour} style={placed(hour / 24)} className={hour % 6 ? "is-minor" : undefined}>
            {String(hour).padStart(2, "0")}
            <i>:00</i>
          </span>
        ))}
      </div>
      <div className="days-rows">
        {week(items, back, now).map((day) => {
          // One with 23 or 25 hours still fills its line.
          const at = (time: number) => (Math.max(time, day.from) - day.from) / (day.to - day.from);
          const chosen = date === day.date;
          const count = day.items.length === 1 ? "1 incident" : `${day.items.length} incidents`;
          return (
            <div key={day.date} className={`day-row${chosen ? " is-on" : ""}${date && !chosen ? " is-off" : ""}`}>
              <button type="button" aria-pressed={chosen} aria-label={`${dayName(day.from, now)}, ${count}`} onClick={() => onDate(chosen ? "" : day.date)}>
                <b>{weekday.format(day.from * 1000)}</b> {new Date(day.from * 1000).getDate()}
              </button>
              <div className="day-line">
                {day.items.map((item) => (
                  <Mark key={item.id} item={item} lit={lit === item.id} out={!shown.has(item)} at={share(at(item.started))} length={share(Math.min(1, at(item.ended ?? now)) - at(item.started))} />
                ))}
                {now >= day.from && now < day.to && <i className="day-now" style={placed(at(now))} />}
              </div>
            </div>
          );
        })}
      </div>
      {last > 0 && (
        <p className="days-weeks">
          <button type="button" className="browser-button" disabled={back >= last} onClick={() => onBack(back + 1)}>
            Earlier week
          </button>
          <button type="button" className="browser-button" disabled={back === 0} onClick={() => onBack(back - 1)}>
            Later week
          </button>
        </p>
      )}
    </section>
  );
}
