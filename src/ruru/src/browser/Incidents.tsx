import "./incidents.css";
import { useEffect, useMemo, useState } from "react";
import type { IncidentItem } from "../app/api";
import { cameraLabel } from "../app/frigate";
import Owl from "../app/Owl";
import { useNow } from "./hooks";
import Incident from "./Incident";
import { camerasIn, matching, NO_FILTER, THREATS, waits, type Filter } from "./incidentData";
import IncidentRow from "./IncidentRow";
import { useLit } from "./lit";
import { useSaved } from "./saved";
import { Meter } from "./Threat";
import { dayName } from "./times";
import WeekChart from "./WeekChart";

function Filters({ items, filter, onChange }: { items: IncidentItem[]; filter: Filter; onChange: (filter: Filter) => void }) {
  const cameras = camerasIn(items);
  // One chosen earlier can have lost its last incident.
  if (filter.camera && !cameras.includes(filter.camera)) cameras.push(filter.camera);
  return (
    <div className="filters" role="group" aria-label="Filters">
      <button type="button" className="browser-button chip" aria-pressed={filter.threat === null && !filter.waiting} onClick={() => onChange({ ...filter, threat: null, waiting: false })}>
        All
      </button>
      <button type="button" className="browser-button chip is-need" aria-pressed={filter.waiting} onClick={() => onChange({ ...filter, waiting: !filter.waiting })}>
        No answer yet <b>{items.filter(waits).length}</b>
      </button>
      {THREATS.map(({ threat, label }) => (
        <button key={threat} type="button" className={`browser-button chip is-${threat}`} aria-pressed={filter.threat === threat} onClick={() => onChange({ ...filter, threat: filter.threat === threat ? null : threat })}>
          <Meter threat={threat === "unknown" ? null : threat} />
          {label}
        </button>
      ))}
      <select className={`browser-button chip${filter.camera ? " is-chosen" : ""}`} aria-label="Camera" value={filter.camera} onChange={(event) => onChange({ ...filter, camera: event.target.value })}>
        <option value="">Every camera</option>
        {cameras.map((camera) => (
          <option key={camera} value={camera}>
            {cameraLabel(camera)}
          </option>
        ))}
      </select>
      <label className={`browser-button chip${filter.date ? " is-chosen" : ""}`}>
        Date
        <input type="date" value={filter.date} onChange={(event) => onChange({ ...filter, date: event.target.value })} />
      </label>
    </div>
  );
}

/** The incidents under the day each began. */
function Days({ items, now, lit }: { items: IncidentItem[]; now: number; lit: string | null }) {
  const days = new Map<string, IncidentItem[]>();
  for (const item of items) {
    const day = dayName(item.started, now);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  return [...days].map(([day, inside]) => (
    <section key={day} aria-label={day}>
      <h2>{day}</h2>
      <ul className="items" aria-label={`Incidents, ${day}`}>
        {inside.map((item) => (
          <IncidentRow key={item.id} item={item} lit={lit === item.id} />
        ))}
      </ul>
    </section>
  ));
}

interface ListProps {
  supported: boolean;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  /** Something to say above the list, such as that one was deleted. */
  notice: string;
}

function List({ supported, filter, onFilter, notice }: ListProps) {
  const { items, error } = useSaved();
  const [back, setBack] = useState(0);
  const { lit, watch } = useLit();
  const now = useNow(true);
  useEffect(() => {
    document.title = "Incidents · Ruru";
  }, []);
  const shown = useMemo(() => (items ? matching(items, filter) : []), [items, filter]);
  const any = items !== null && items.length > 0;
  return (
    <div className="page incidents" {...watch}>
      <header className="page-head">
        <h1>Incidents</h1>
        {any && <input className="search" type="search" aria-label="Search incidents" placeholder="Search" value={filter.text} onChange={(event) => onFilter({ ...filter, text: event.target.value })} />}
      </header>
      <p className="browser-saved" role="status">
        {notice}
      </p>
      {error && (
        <p className="test-failed" role="alert">
          {error}
        </p>
      )}
      {any && (
        <>
          <WeekChart items={items} shown={new Set(shown)} now={now} back={back} onBack={setBack} date={filter.date} onDate={(date) => onFilter({ ...filter, date })} lit={lit} />
          <Filters items={items} filter={filter} onChange={onFilter} />
        </>
      )}
      {!items && !error && <p className="muted">Loading…</p>}
      {items?.length === 0 && (
        <div className="empty">
          <Owl mood={supported ? "awake" : "puzzled"} />
          <p>{supported ? "Nothing has happened yet. Incidents appear here when the security agent finds one." : "Incidents come from the security agent, which needs Ruru’s Ubuntu .deb."}</p>
        </div>
      )}
      {any && shown.length === 0 && (
        <div className="empty">
          <Owl mood="puzzled" />
          <p>No incidents match.</p>
          <button type="button" className="browser-button" onClick={() => onFilter(NO_FILTER)}>
            Show all
          </button>
        </div>
      )}
      <Days items={shown} now={now} lit={lit} />
    </div>
  );
}

/** The incidents, or the one called `id`. The filters stay while one is open. */
export default function Incidents({ id, supported }: { id: string; supported: boolean }) {
  const [filter, setFilter] = useState(NO_FILTER);
  const [deleted, setDeleted] = useState<string | null>(null);
  // Said once, on the way back from it.
  if (deleted !== null && id && id !== deleted) setDeleted(null);
  const narrow = (next: Filter) => {
    setFilter(next);
    setDeleted(null);
  };
  if (id) return <Incident key={id} id={id} onDeleted={() => setDeleted(id)} />;
  return <List supported={supported} filter={filter} onFilter={narrow} notice={deleted === null ? "" : "Deleted."} />;
}
