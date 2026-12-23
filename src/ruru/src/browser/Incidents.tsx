import "./incidents.css";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { IncidentItem } from "../app/api";
import { cameraLabel } from "../app/frigate";
import Owl from "../app/Owl";
import { useAnswers } from "./answers";
import { UndoBar } from "./QuickAnswer";
import Harmless from "./Harmless";
import { useNow } from "./hooks";
import Icon from "./Icon";
import Incident from "./Incident";
import { camerasIn, matching, NO_FILTER, THREATS, waits, type Filter } from "./incidentData";
import IncidentRow, { Picture } from "./IncidentRow";
import { useLit } from "./lit";
import { useSaved } from "./saved";
import { scroller } from "./scroller";
import { useNear, useScrolled, useSteady } from "./settled";
import { Meter } from "./Threat";
import { clock, dayName, dayOf } from "../app/times";
import { counted, runs, tally } from "./triage";
import { useTitle } from "./title";
import WeekChart from "./WeekChart";

const NONE: IncidentItem[] = [];

interface Chosen {
  name: string;
  without: Partial<Filter>;
}

function chosenIn(filter: Filter): Chosen[] {
  const chosen: Chosen[] = [];
  const threat = THREATS.find((one) => one.threat === filter.threat);
  if (threat) chosen.push({ name: threat.label, without: { threat: null } });
  if (filter.camera) chosen.push({ name: cameraLabel(filter.camera), without: { camera: "" } });
  if (filter.date) chosen.push({ name: dayOf(new Date(`${filter.date}T12:00`).getTime() / 1000), without: { date: "" } });
  return chosen;
}

function Filters({ items, filter, onChange, children }: { items: IncidentItem[]; filter: Filter; onChange: (filter: Filter) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const cameras = camerasIn(items);
  if (filter.camera && !cameras.includes(filter.camera)) cameras.push(filter.camera);
  const chosen = chosenIn(filter);
  const waiting = items.filter(waits).length;
  const plain = chosen.length === 0 && !filter.waiting;
  return (
    <div className="filters" role="group" aria-label="Filters">
      <div className="filters-first">
        <button type="button" className="browser-button filter-chip" aria-pressed={plain} onClick={() => onChange({ ...NO_FILTER, text: filter.text })}>
          All
        </button>
        <button type="button" className="browser-button filter-chip is-need" aria-pressed={filter.waiting} onClick={() => onChange({ ...filter, waiting: !filter.waiting })}>
          No answer yet{" "}
          {waiting > 0 && <b>{waiting}</b>}
        </button>
        <button type="button" className="browser-button filter-chip filters-open" aria-expanded={open} aria-controls="filters-more" onClick={() => setOpen((now) => !now)}>
          Filters {chosen.length > 0 && <b>{chosen.length}</b>}
        </button>
      </div>
      {children}
      <div id="filters-more" className={`filters-more${open ? " is-open" : ""}`}>
        <div className="filters-threats" role="group" aria-label="Threat">
          {THREATS.map(({ threat, label }) => (
            <button key={threat} type="button" className={`browser-button filter-chip is-${threat}`} aria-pressed={filter.threat === threat} onClick={() => onChange({ ...filter, threat: filter.threat === threat ? null : threat })}>
              <Meter threat={threat === "unknown" ? null : threat} />
              {label}
            </button>
          ))}
        </div>
        <select className={`browser-button filter-chip${filter.camera ? " is-chosen" : ""}`} aria-label="Camera" value={filter.camera} onChange={(event) => onChange({ ...filter, camera: event.target.value })}>
          <option value="">Every camera</option>
          {cameras.map((camera) => (
            <option key={camera} value={camera}>
              {cameraLabel(camera)}
            </option>
          ))}
        </select>
        <label className={`browser-button filter-chip${filter.date ? " is-chosen" : ""}`}>
          Date
          <input type="date" value={filter.date} onChange={(event) => onChange({ ...filter, date: event.target.value })} />
        </label>
      </div>
      {chosen.length > 0 && (
        <ul className={`filters-chosen${open ? " is-open" : ""}`} aria-label="Chosen filters">
          {chosen.map(({ name, without }) => (
            <li key={name}>
              <button type="button" className="browser-button filter-chip is-chosen" aria-label={`Remove filter ${name}`} onClick={() => onChange({ ...filter, ...without })}>
                {name} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Fold({ items, lit }: { items: IncidentItem[]; lit: string | null }) {
  const [open, setOpen] = useState(false);
  const newest = items[0];
  const oldest = items[items.length - 1];
  return (
    <li className={`folded${open ? " is-open" : ""}`}>
      <button type="button" className="folded-button" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        <span className="harmless-pile" aria-hidden="true">
          {items.slice(0, 3).map((item) => (
            <Picture key={item.id} item={item} className="harmless-picture" />
          ))}
        </span>
        <span className="folded-text">
          <b>{items.length} harmless, all fine</b>
          <small>
            {clock(oldest.started)} to {clock(newest.started)}
          </small>
        </span>
        <Icon name="next" />
      </button>
      {open && (
        <ul className="items">
          {items.map((item) => (
            <IncidentRow key={item.id} item={item} lit={lit === item.id} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Days({ items, now, lit, narrowed, sought }: { items: IncidentItem[]; now: number; lit: string | null; narrowed: boolean; sought: string }) {
  const [open] = useState(() => new Set(items.filter(waits).map(({ id }) => id)));
  const { given } = useAnswers();
  const days = new Map<string, IncidentItem[]>();
  for (const item of items) {
    const day = dayName(item.started, now);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  return [...days].map(([day, inside]) => (
    <section key={day} className="day" aria-label={day}>
      <header className="day-head">
        <h2>{day}</h2>
        <p className="muted">{tally(inside)}</p>
      </header>
      <ul className="items" aria-label={`Incidents, ${day}`}>
        {runs(inside, (item) => narrowed || open.has(item.id) || given.has(item.id)).map((run) =>
          run.folded ? <Fold key={`fold ${run.items[run.items.length - 1].id}`} items={run.items} lit={lit} /> : run.items.map((item) => <IncidentRow key={item.id} item={item} lit={lit === item.id} sought={sought} />),
        )}
      </ul>
    </section>
  ));
}

interface ListProps {
  supported: boolean;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  notice: string;
}

function List({ supported, filter, onFilter, notice }: ListProps) {
  const { items: saved, error } = useSaved();
  const { answers, given } = useAnswers();
  const [back, setBack] = useState(0);
  const { lit, watch } = useLit();
  const now = useNow(true);
  const near = useNear();
  const scrolled = useScrolled();
  const { steady, news, settle } = useSteady(saved ?? NONE, near || scrolled);
  const items = saved && steady;
  const title = useRef<HTMLHeadingElement>(null);
  useTitle("Incidents");
  const shown = useMemo(() => {
    const found = new Set(matching(steady, filter));
    const kept = filter.waiting ? matching(steady, { ...filter, waiting: false }).filter((item) => given.has(item.id)) : [];
    for (const item of kept) found.add(item);
    return steady.filter((item) => found.has(item));
  }, [steady, filter, given]);
  const narrow = (next: Filter) => {
    answers.forget();
    onFilter(next);
  };
  const any = items !== null && items.length > 0;
  const narrowed = filter.text !== "" || filter.waiting || chosenIn(filter).length > 0;
  return (
    <div className={`page incidents${any ? "" : " is-bare"}`} {...watch}>
      <header className="page-head">
        <h1 ref={title} tabIndex={-1}>
          Incidents
        </h1>
        {any && <input className="incidents-search" type="search" enterKeyHint="search" aria-label="Search incidents" placeholder="Search" value={filter.text} onChange={(event) => narrow({ ...filter, text: event.target.value })} />}
      </header>
      <p className="browser-saved" role="status">
        {notice}
      </p>
      <UndoBar onUndone={() => title.current?.focus({ preventScroll: true })} />
      {error && any && (
        <div className="undo-bar is-lost is-list" role="alert">
          <p>{error} This is the last list it sent.</p>
        </div>
      )}
      {news.length > 0 && (
        <button
          type="button"
          className="browser-button news"
          onClick={() => {
            settle();
            scroller().scrollTop = 0;
            title.current?.focus({ preventScroll: true });
          }}
        >
          {news.length === 1 ? `New: ${news[0].title}` : `${counted(news.length, "new incident")}`}
        </button>
      )}
      {any && (
        <Filters items={items} filter={filter} onChange={narrow}>
          <WeekChart items={items} shown={new Set(shown.map(({ id }) => id))} now={now} back={back} onBack={setBack} date={filter.date} onDate={(date) => narrow({ ...filter, date })} lit={lit} />
        </Filters>
      )}
      <div className="incidents-list">
        {error && !any && (
          <p className="lost" role="alert">
            {error}
          </p>
        )}
        {any && !narrowed && <Harmless items={items} stay onCleared={() => title.current?.focus({ preventScroll: true })} />}
        {!items && !error && <Waiting />}
        {items?.length === 0 && (
          <div className="empty">
            <Owl mood={supported ? "awake" : "puzzled"} />
            <p>{supported ? "Nothing has happened yet. Incidents appear here when the security agent finds one." : "Incidents come from the security agent, which needs Ruru’s Ubuntu .deb."}</p>
          </div>
        )}
        {any && shown.length === 0 && (
          <div className="empty">
            <Owl mood={filter.waiting && chosenIn(filter).length === 0 && !filter.text ? "awake" : "puzzled"} />
            <p>{filter.waiting && chosenIn(filter).length === 0 && !filter.text ? "Everything has an answer." : "No incidents match."}</p>
            <button type="button" className="browser-button" onClick={() => narrow(NO_FILTER)}>
              Show all
            </button>
          </div>
        )}
        {any && <Days items={shown} now={now} lit={lit} narrowed={narrowed} sought={filter.text} />}
      </div>
    </div>
  );
}

function Waiting() {
  return (
    <div className="waiting" role="status">
      <span className="visually-hidden">Loading incidents…</span>
      {[0, 1, 2, 3].map((row) => (
        <span key={row} className="waiting-row" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ))}
    </div>
  );
}

export default function Incidents({ id, supported }: { id: string; supported: boolean }) {
  const [filter, setFilter] = useState(NO_FILTER);
  const [deleted, setDeleted] = useState<string | null>(null);
  if (deleted !== null && id && id !== deleted) setDeleted(null);
  const narrow = (next: Filter) => {
    setFilter(next);
    setDeleted(null);
  };
  if (id) return <Incident key={id} id={id} onDeleted={() => setDeleted(id)} />;
  return <List supported={supported} filter={filter} onFilter={narrow} notice={deleted === null ? "" : "Deleted."} />;
}
