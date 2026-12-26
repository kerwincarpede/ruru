import "./home.css";
import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import type { AppInfo, IncidentItem, Settings } from "../../app/api";
import Owl from "../../app/Owl";
import { useReach } from "../../app/reach";
import State, { Loading } from "../../ui/State";
import { lookAt } from "../gaze";
import type { Release } from "../health";
import { useSaved } from "../saved";
import { useNear, useSteady } from "../settled";
import { useTitle } from "../title";
import { useKeptScroll } from "../useKeptScroll";
import Alarm from "./Alarm";
import Clear from "./Clear";
import Focus from "./Focus";
import { greeting, lastSeen, shown, sorted } from "./front";
import { houseOf, wrongIn } from "./house";
import House, { Problems } from "./House";
import Lately from "./Lately";
import Today from "./Today";
import { useMinute } from "./useMinute";
import { useRelease, useStatus } from "./useStatus";

const NONE: IncidentItem[] = [];

export interface HomeProps {
  settings: Settings;
  info: AppInfo;
  reachable: boolean;
  release: Release | null;
  onRelease: (release: Release) => void;
}

const look = (event: PointerEvent) => {
  if (event.pointerType === "mouse" && event.target instanceof Element) lookAt(event.target.closest("[data-incident]"));
};

export default function Home({ settings, info, reachable, release, onRelease }: HomeProps) {
  useTitle("Home");
  const agent = info.securityAgent;
  const { ok } = useReach();
  const { status, at, error: statusError } = useStatus();
  const { items: saved, error: savedError } = useSaved();
  const current = useRelease(status?.version, at, settings.updateChannel, release, onRelease);
  const now = useMinute();
  const { live, check, wait } = useMemo(() => sorted(saved ?? NONE), [saved]);
  const { steady } = useSteady(check, useNear());
  const page = useKeptScroll<HTMLDivElement>((agent && !saved) || live.length > 0 ? "" : "home");
  const left = useRef<string | null>(null);

  const house = houseOf(status, settings, info, reachable, current, now);
  const error = ok ? (statusError ?? (agent ? savedError : null)) : null;
  const off = agent && status?.agent?.enabled === false;
  const watching = agent && status?.agent?.enabled === true && status.agent.running && status.agent.connected;
  const items = saved ?? NONE;
  const { main, lately } = shown(items, steady);
  const asks = steady.length > 0;
  const top = main?.id ?? null;

  useEffect(() => {
    if (left.current === null || (left.current === top && asks)) return;
    left.current = null;
    document.getElementById(asks ? "focus" : "home")?.focus({ preventScroll: true });
  }, [top, asks]);
  const start = () => document.getElementById("home")?.focus({ preventScroll: true });

  if (agent && !saved) {
    return savedError && ok ? (
      <State mood="puzzled" title="Ruru needs attention" alert>
        <p>{savedError}</p>
      </State>
    ) : (
      <Loading />
    );
  }
  if (live.length > 0) {
    return (
      <Alarm item={live[0]} others={live.slice(1)} watching={status === null || watching}>
        <Problems house={house} off={off} />
      </Alarm>
    );
  }
  const { title, mood } = greeting({ check: check.length, agent, watching, wrong: error !== null || wrongIn(house), told: status !== null, reached: ok });
  return (
    <div ref={page} className={["home", !main && "is-bare", main && lately.length === 0 && "is-single"].filter(Boolean).join(" ")} onPointerOver={look}>
      <header className="home-hello">
        <Owl mood={mood} />
        <div>
          <h1 id="home" tabIndex={-1}>
            {title}
          </h1>
          {agent && <p className="number">{lastSeen(items, watching, now)}</p>}
          {house.brief && <p className="home-brief">{house.brief}</p>}
          <Clear items={wait} more={asks} onCleared={start} />
        </div>
      </header>
      <div className="home-wrong">
        {error && (
          <p className="home-error" role="alert">
            {error}
          </p>
        )}
        <Problems house={house} off={off} />
      </div>
      {main && (
        <Focus
          item={main}
          asks={asks}
          now={now}
          onAnswered={() => {
            left.current = main.id;
          }}
        />
      )}
      {lately.length > 0 && <Lately items={lately} now={now} />}
      <House house={house} />
      {agent && <Today items={items} now={now} />}
    </div>
  );
}
