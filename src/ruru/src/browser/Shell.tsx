import "./shell.css";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { securityIncidents, type IncidentItem } from "../app/api";
import Owl from "../app/Owl";
import { clock } from "../app/times";
import Message from "../ui/Message";
import { clearUndo } from "../ui/message";
import { Names } from "../ui/names";
import Sheet from "../ui/Sheet";
import { useAccess } from "./access";
import Activity from "./activity/Activity";
import { activityAddress, dayAddress } from "./address";
import { announce, useAnnounced } from "./announce";
import { AnswersContext, useAnswering, useAnswers } from "./answers";
import { namesIn, rang } from "./cause";
import { toCheck } from "./checks";
import { createDetails, DetailsContext, useKnownDetail } from "./details";
import { closeOver, openPath, useVisit } from "./history";
import { sorted } from "./home/front";
import LiveBar from "./home/LiveBar";
import { PlaceContext, useMakePlace } from "./incidents/usePlace";
import { useKeys } from "./keys";
import Rail from "./Rail";
import { Saved } from "./saved";
import TopLine from "./TopLine";
import { LIVE_MS, useLive } from "./useLive";

const COUNT_MS = 30_000;
const LINK_WORKS = 24 * 60 * 60;

const noIncidents = () => Promise.resolve<IncidentItem[]>([]);

function Announced() {
  return (
    <p className="visually-hidden" aria-live="polite">
      {useAnnounced()}
    </p>
  );
}

const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short" });

function linkWorks(ended: number | null): string {
  if (ended === null) return "The link works for a day after it ends";
  const until = ended + LINK_WORKS;
  return `Link works until ${DAY.format(until * 1000)} ${clock(until)}`;
}

function LinkBar({ id }: { id: string | null }) {
  const incident = useKnownDetail(id);
  const { answers } = useAnswers();
  useEffect(() => {
    if (incident) answers.saw([incident]);
  }, [answers, incident]);
  return (
    <header className="link-bar">
      <Owl mood="scanning" />
      <p>
        <b>One incident</b>
        <span className="number">{incident && linkWorks(incident.ended)}</span>
      </p>
    </header>
  );
}

interface ShellProps {
  agent: boolean;
  name?: string;
  settings?: ReactNode;
  onSignOut: () => void;
  children: ReactNode;
}

export default function Shell({ agent, name, settings, onSignOut, children }: ShellProps) {
  const visit = useVisit();
  const { page, incident, over } = visit;
  const access = useAccess();
  const linked = access === "incident";
  const listing = agent && !linked;
  const listed = page === "home" || page === "grid" || page === "incidents";
  const { value, error } = useLive(listing ? securityIncidents : noIncidents, listed ? LIVE_MS : COUNT_MS, listing);
  const { answers, shown } = useAnswering(value, listing, page, over?.kind === "activity");
  const items = linked ? null : shown;
  const [details] = useState(createDetails);
  const place = useMakePlace(items, details, visit);
  const chosen = useSyncExternalStore(place.store.subscribe, () => place.store.now().item?.id ?? null);

  const newest = items?.[0];
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!newest) return;
    if (seen.current !== null && newest.id !== seen.current && newest.ended === null) announce(`New incident: ${newest.title}`);
    seen.current = newest.id;
  }, [newest]);

  const saved = useMemo(() => ({ items, error }), [items, error]);
  const words = JSON.stringify(namesIn(items ?? []));
  const names = useMemo(() => new Set(JSON.parse(words) as string[]), [words]);

  const happening = sorted(items ?? []).live[0] ?? null;
  const looking = page === "incidents" ? (chosen ?? incident) : null;
  const covering = over?.kind;
  useEffect(() => clearUndo, [page, looking, covering]);
  const barred = happening !== null && page !== "home" && looking !== happening.id;

  const activity = page === "incidents" && (chosen ?? incident) ? activityAddress((chosen ?? incident) as string) : dayAddress();
  const active = over?.kind === "activity" ? over : null;
  const [last, setLast] = useState(active);
  if (active && (active.incident !== last?.incident || active.day !== last.day)) setLast(active);
  const [pulled, setPulled] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pull = useCallback((by: number | null) => {
    if (by !== null) root.current?.style.setProperty("--pulled", `${by}px`);
    setPulled(by !== null);
  }, []);
  const close = useCallback(() => closeOver(), []);
  const offered = listing && !over;
  useKeys({ a: () => openPath(activity) }, { on: offered });
  useKeys({ a: close }, { on: active !== null, over: true });
  const shownActivity = active ?? last ?? { kind: "activity" as const, incident: page === "incidents" ? (chosen ?? incident) : null, day: null };

  return (
    <Names value={names}>
      <Saved value={saved}>
        <AnswersContext value={answers}>
          <DetailsContext value={details}>
            <PlaceContext value={place}>
              <div ref={root} className={["ruru", linked && "is-linked", barred && "has-live-bar", active && "is-behind"].filter(Boolean).join(" ")}>
                <TopLine />
                <div className="shell" inert={over !== null}>
                  <a
                    className="skip"
                    href="#page"
                    onClick={(event) => {
                      event.preventDefault();
                      document.getElementById("page")?.focus();
                    }}
                  >
                    Skip to the page
                  </a>
                  {!linked && (
                    <Rail
                      agent={agent}
                      name={name}
                      page={page}
                      incidents={page === "incidents" ? visit.path : undefined}
                      activity={activity}
                      unchecked={items?.filter(toCheck).length ?? 0}
                      alarm={happening !== null && rang(happening)}
                      onPull={pull}
                      onSignOut={onSignOut}
                    />
                  )}
                  <div className="shell-page">
                    {linked && <LinkBar id={incident} />}
                    {barred && <LiveBar incident={happening} />}
                    <main id="page" tabIndex={-1}>
                      {children}
                    </main>
                  </div>
                </div>
                <Sheet label="Activity" open={active !== null} peek={pulled} onClose={close} className="activity-sheet">
                  {(handle) => <Activity incident={shownActivity.incident} day={shownActivity.day} handle={handle} onClose={close} />}
                </Sheet>
                {over?.kind === "settings" && settings}
                <Message />
                <Announced />
              </div>
            </PlaceContext>
          </DetailsContext>
        </AnswersContext>
      </Saved>
    </Names>
  );
}
