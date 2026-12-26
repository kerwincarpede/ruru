import "./grid.css";
import { useMemo, useState } from "react";
import type { IncidentItem } from "../../app/api";
import { useReach } from "../../app/reach";
import Button, { IconButton } from "../../ui/Button";
import Segments from "../../ui/Segments";
import Select from "../../ui/Select";
import State, { Loading } from "../../ui/State";
import { Search } from "../../ui/TextField";
import { INCIDENTS } from "../address";
import { useAnswers } from "../answers";
import { KINDS, toCheck } from "../checks";
import { openPath, useKept } from "../history";
import Clear from "../home/Clear";
import { useMinute } from "../home/useMinute";
import { useKeys } from "../keys";
import { useSaved } from "../saved";
import { useNear, useSteady } from "../settled";
import { useTitle } from "../title";
import { clearable, counted } from "../triage";
import { useKeptScroll } from "../useKeptScroll";
import { ALL, ANYTHING, byDay, cameraOptions, chosenIn, dayOptions, found, narrowed, THREAT_OPTIONS, type Wanted } from "./found";
import Row from "./Row";
import Tile from "./Tile";
import { keepView, keptView, type View } from "./view";

const NONE: IncidentItem[] = [];
const SCROLLED = 120;

const VIEWS = [
  { value: "timeline" as const, label: "Timeline", icon: "timeline" as const },
  { value: "grid" as const, label: "Grid", icon: "grid" as const },
  { value: "list" as const, label: "List", icon: "list" as const },
];

export interface GridProps {
  supported: boolean;
}

interface HeadProps {
  items: IncidentItem[];
  shown: number;
  wanted: Wanted;
  now: number;
  view: View;
  onWanted: (wanted: Wanted) => void;
  onView: (view: View) => void;
}

function Head({ items, shown, wanted, now, view, onWanted, onView }: HeadProps) {
  const [open, setOpen] = useKept("filters", false);
  const chosen = chosenIn(wanted);
  const set = (more: Partial<Wanted>) => onWanted({ ...wanted, ...more });
  const some = narrowed(wanted);
  const picked = (value: string) => (value === ANYTHING ? "grid-select" : "grid-select is-chosen");
  return (
    <header className="grid-head">
      <h1 id="grid" tabIndex={-1}>
        Incidents
      </h1>
      <p className={some ? "grid-count number is-some" : "grid-count number"} role="status">
        {some ? `${shown} of ${items.length}` : items.length}
      </p>
      <Segments className="grid-kinds" label="Which incidents" value={wanted.kind} options={KINDS} onChange={(kind) => set({ kind })} />
      <div id="grid-selects" className={open ? "grid-selects is-open" : "grid-selects"} role="group" aria-label="Filters">
        <Select className={picked(wanted.threat)} label="Threat" value={wanted.threat} options={THREAT_OPTIONS} onChange={(threat) => set({ threat })} />
        <Select className={picked(wanted.camera)} label="Camera" value={wanted.camera} options={cameraOptions(items, wanted.camera)} onChange={(camera) => set({ camera })} />
        <Select className={picked(wanted.day)} label="Day" value={wanted.day} options={dayOptions(items, wanted.day, now)} onChange={(day) => set({ day })} />
      </div>
      <Search className="grid-search" label="Search incidents" value={wanted.text} onChange={(text) => set({ text })} />
      <span className="grid-more">
        <IconButton icon="filter" label={chosen > 0 ? `Filters, ${chosen} chosen` : "Filters"} hint="Threat, camera and day" aria-expanded={open} aria-controls="grid-selects" onClick={() => setOpen(!open)} />
        {chosen > 0 && (
          <span className="grid-chosen number" aria-hidden="true">
            {chosen}
          </span>
        )}
      </span>
      <Segments className="grid-views" label="Show as" value={view} options={VIEWS} onChange={(next) => (next === "timeline" ? openPath(INCIDENTS) : onView(next))} />
    </header>
  );
}

function Nothing({ supported }: { supported: boolean }) {
  return supported ? (
    <State title="No incidents yet" mood="scanning" />
  ) : (
    <State title="No incidents here" mood="puzzled">
      <p>Incidents come from the security agent, which needs Ruru’s Ubuntu .deb.</p>
    </State>
  );
}

export default function Grid({ supported }: GridProps) {
  useTitle("Incidents");
  const { items: saved, error } = useSaved();
  const { ok } = useReach();
  const { answers, given } = useAnswers();
  const [wanted, setWanted] = useKept<Wanted>("wanted", ALL);
  const [view, setView] = useState<View>(keptView);
  const [scrolled, setScrolled] = useState(false);
  const near = useNear();
  const { steady, news, settle } = useSteady(saved ?? NONE, saved !== null && (near || scrolled));
  const box = useKeptScroll<HTMLDivElement>(saved?.length ? "grid" : "");
  const now = useMinute();
  useKeys({ g: () => openPath(INCIDENTS) });

  const shown = useMemo(() => found(steady, wanted, now, (item) => given.has(item.id) && toCheck({ ...item, response: null })), [steady, wanted, now, given]);
  const top = () => {
    box.current?.scrollTo?.({ top: 0 });
  };
  const start = () => document.getElementById("grid")?.focus({ preventScroll: true });
  const narrow = (next: Wanted) => {
    answers.forget();
    settle();
    setWanted(next);
    top();
  };
  if (!saved) {
    if (!error || !ok) return <Loading />;
    return (
      <State mood="puzzled" title="Can’t show the incidents" alert>
        <p>{error}</p>
      </State>
    );
  }
  if (saved.length === 0) return <Nothing supported={supported} />;
  const wait = wanted.kind === "check" ? found(steady.filter(clearable), { ...wanted, kind: "all" }, now) : NONE;
  const plain = chosenIn(wanted) === 0 && wanted.text.trim() === "";
  return (
    <div className="grid">
      <Head
        items={steady}
        shown={shown.length}
        wanted={wanted}
        now={now}
        view={view}
        onWanted={narrow}
        onView={(next) => {
          keepView(next);
          setView(next);
          top();
        }}
      />
      <div className="grid-body">
        {news.length > 0 && (
          <Button
            kind="main"
            onClick={() => {
              settle();
              top();
              start();
            }}
          >
            {news.length === 1 ? `New: ${news[0].title}` : counted(news.length, "new incident")}
          </Button>
        )}
        <div ref={box} className="grid-scroll" onScroll={(event) => setScrolled(event.currentTarget.scrollTop > SCROLLED)}>
          {error && ok && (
            <p className="grid-error" role="alert">
              {error} This is the last list it sent.
            </p>
          )}
          <Clear items={wait} more={shown.length > 0} onCleared={start} />
          {shown.length === 0 && (
            <div className="grid-none">
              <State mood="scanning" title={wanted.kind === "check" && plain ? "Nothing to check" : "Nothing matches"}>
                <Button onClick={() => narrow(ALL)}>Show all</Button>
              </State>
            </div>
          )}
          {view === "grid" ? (
            <ul className="grid-tiles" aria-label="Incidents">
              {shown.map((item) => (
                <li key={item.id}>
                  <Tile item={item} now={now} sought={wanted.text} />
                </li>
              ))}
            </ul>
          ) : (
            byDay(shown, now).map(({ day, items }) => (
              <section key={day} className="grid-day" aria-label={day}>
                <h2>{day}</h2>
                <ul aria-label={`Incidents, ${day}`}>
                  {items.map((item) => (
                    <Row key={item.id} item={item} sought={wanted.text} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
