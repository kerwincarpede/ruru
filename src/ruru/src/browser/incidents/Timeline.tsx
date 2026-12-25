import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { flushSync } from "react-dom";
import type { IncidentItem } from "../../app/api";
import { clock, dayName } from "../../app/times";
import { IconButton } from "../../ui/Button";
import Icon from "../../ui/Icon";
import { showMessage } from "../../ui/message";
import Name from "../../ui/Name";
import Segments from "../../ui/Segments";
import type { HandleProps } from "../../ui/useDrag";
import { LiveTag } from "../../ui/ThreatChip";
import Working from "../../ui/Working";
import { GRID } from "../address";
import { causeOf, laterAlarms, rang, sensorWords } from "../cause";
import { canWait, KINDS, live, toCheck, type Kind } from "../checks";
import { useDetails } from "../details";
import { DOING } from "../following";
import { openPath } from "../history";
import Day from "./Day";
import Grip from "./Grip";
import { createEngine, type Engine } from "./engine";
import { iconFor } from "./moments";
import { pictureKey } from "./pictures";
import Still from "./Still";
import { layOut, rowOf, tooTall, type Geometry, type Laid } from "./timeline";
import { usePlacePart, usePlaceActions, usePlaceStore } from "./usePlace";

const DRAGS = 4;
const NOTHING: Record<Kind, string> = { all: "", alarm: "No alarms", check: "Nothing to check" };

interface CardProps {
  item: IncidentItem;
  picture: string | null;
  top: number | undefined;
  now: boolean;
  onChoose: (id: string) => void;
}

const Card = memo(function Card({ item, picture, top, now, onChoose }: CardProps) {
  const { alarm, words } = causeOf(item);
  const [later] = laterAlarms(item);
  const said = later && sensorWords(later.sensors);
  return (
    <button type="button" className={now ? "timeline-card is-now" : "timeline-card"} style={{ top }} data-id={item.id} aria-current={now ? "true" : undefined} tabIndex={now ? 0 : -1} onClick={() => onChoose(item.id)}>
      <span className="timeline-picture">
        <Still picture={picture} />
        <span className={rang(item) ? "timeline-badge is-alarm" : "timeline-badge"}>
          <Icon name={rang(item) ? "siren" : iconFor(item.title)} />
        </span>
        {item.doing && <Working label={DOING[item.doing.what]} />}
      </span>
      <span className="timeline-words">
        {live(item) && <LiveTag alarm={rang(item)} short />}
        <b>{item.title}</b>
        <small className={alarm ? "is-alarm" : undefined}><Name>{words}</Name></small>
        {later && (
          <small className="is-alarm">
            <Name>{said ? { ...said, before: "Then alarm: " } : "Then an alarm"}</Name>
          </small>
        )}
        <span className="visually-hidden">{`${dayName(item.started)} ${clock(item.started)}${toCheck(item) ? ", to check" : ""}`}</span>
      </span>
    </button>
  );
});

function Marks({ items, geometry }: { items: IncidentItem[]; geometry: Geometry }) {
  return (
    <div aria-hidden="true">
      {geometry.gaps.map(({ y, height, text, day }) => (
        <div key={y}>
          <span className="timeline-quiet" style={{ top: y + 3, height: height - 6 }} />
          {text && (
            <span className={day ? "timeline-day" : "timeline-gap"} style={{ top: y + height / 2 }}>
              {text}
            </span>
          )}
        </div>
      ))}
      {geometry.boxes.map(({ y, height, label, red, ticks }, index) => {
        const item = items[index];
        if (!item) return null;
        const { alarm } = causeOf(item);
        return (
          <div key={item.id}>
            <span
              className={["timeline-bar", alarm && "is-alarm", live(item) && "is-live"].filter(Boolean).join(" ")}
              style={{ top: y, height, background: red === null ? undefined : `linear-gradient(var(--red-line) ${red.toFixed(0)}px, var(--mute) 0)` }}
            />
            {ticks.map((top) => (
              <span key={top} className="timeline-tick" style={{ top }} />
            ))}
            <span className="timeline-time number" style={{ top: label }}>
              {toCheck(item) && <i className="timeline-check" title="To check" />}
              {canWait(item) && <i className="timeline-check is-later" title="Not answered" />}
              {clock(item.started)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

interface Drawn extends Laid {
  items: IncidentItem[];
  snug: boolean;
}

interface TimelineProps {
  drawer?: boolean;
  closed?: boolean;
  swipe?: HandleProps;
  onChosen?: () => void;
}

export default function Timeline({ drawer = false, closed = false, swipe, onChosen }: TimelineProps) {
  const store = usePlaceStore();
  const details = useDetails();
  const actions = usePlaceActions();
  const incidents = usePlacePart((place) => place.incidents);
  const kind = usePlacePart((place) => place.kind);
  const chosen = usePlacePart((place) => place.item?.id ?? null);
  const day = usePlacePart((place) => place.item && dayName(place.item.started));
  const last = usePlacePart((place) => Math.max(0, place.moments.length - 1));
  const index = usePlacePart((place) => place.index);
  const place = incidents.findIndex(({ id }) => id === chosen);

  const view = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const engine = useRef<Engine>(null);

  const [items, setItems] = useState(incidents);
  const [size, setSize] = useState({ width: 0, height: 0, turn: 0 });
  const [drawn, setDrawn] = useState<Drawn | null>(null);

  const catchUp = useCallback(() => setItems(store.now().incidents), [store]);
  useEffect(() => {
    if (!engine.current?.busy()) catchUp();
  }, [incidents, catchUp]);

  useEffect(() => {
    if (!scroller.current || !list.current || !playhead.current || !time.current) return;
    const made = createEngine({ scroller: scroller.current, list: list.current, playhead: playhead.current, clock: time.current }, {
      scrub: actions.scrub,
      onRest: () => {
        catchUp();
        actions.settle();
      },
    });
    engine.current = made;
    const stop = store.subscribe(() => made.follow(store.now()));
    return () => {
      stop();
      made.stop();
      engine.current = null;
    };
  }, [store, actions, catchUp]);

  useLayoutEffect(() => {
    const box = view.current;
    if (!box) return;
    const measure = () => setSize((was) => (was.width === box.clientWidth && was.height === box.clientHeight ? was : { width: box.clientWidth, height: box.clientHeight, turn: was.turn }));
    measure();
    void document.fonts?.ready.then(() => setSize((was) => ({ ...was, turn: was.turn + 1 })));
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => flushSync(measure));
    sizes.observe(box);
    return () => sizes.disconnect();
  }, []);

  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const cards = [...box.querySelectorAll<HTMLElement>(".timeline-card")];
    const now = Date.now() / 1000;
    const height = size.height || 400;
    box.classList.remove("is-snug");
    const heights = () => cards.map((card) => card.offsetHeight);
    let tall = heights();
    const snug = tooTall(tall, height);
    box.classList.toggle("is-snug", snug);
    if (snug) tall = heights();
    const rows = items.map((item) => rowOf(item, details.get(item.id).detail, now));
    setDrawn({ items, ids: items.map(({ id }) => id), geometry: layOut(rows, tall, height, now, drawer), snug });
  }, [items, size, details, drawer]);

  useLayoutEffect(() => {
    if (!drawn || !list.current) return;
    const find = (name: string) => [...(list.current?.querySelectorAll<HTMLElement>(name) ?? [])];
    engine.current?.lay(drawn, { cards: find(".timeline-card"), labels: find(".timeline-time") }, store.now());
  }, [drawn, store]);

  useEffect(() => {
    const active = document.activeElement;
    if (!chosen || !active?.matches(".timeline-card") || active.getAttribute("data-id") === chosen) return;
    list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(chosen)}"]`)?.focus({ preventScroll: true });
  }, [chosen]);

  const chosenNow = useRef(onChosen);
  useEffect(() => {
    chosenNow.current = onChosen;
  });
  const choose = useCallback(
    (id: string) => {
      actions.choose(id);
      chosenNow.current?.();
    },
    [actions],
  );
  const wheel = () => {
    actions.pause();
    engine.current?.wheel();
  };
  const wheelAlong = ({ deltaY }: ReactWheelEvent) => {
    wheel();
    scroller.current?.scrollBy({ top: deltaY, behavior: "instant" });
  };
  const hold = (there: boolean) => (down: ReactPointerEvent<HTMLDivElement>) => {
    if (down.button !== 0 || !view.current) return;
    down.preventDefault();
    const element: HTMLElement = down.currentTarget;
    element.setPointerCapture?.(down.pointerId);
    element.focus({ preventScroll: true });
    actions.pause();
    const { top } = view.current.getBoundingClientRect();
    const from = down.clientY;
    const listening = new AbortController();
    const { signal } = listening;
    let on = there;
    if (on) engine.current?.grab(from - top, true);
    element.addEventListener(
      "pointermove",
      (move: PointerEvent) => {
        if (move.pointerId !== down.pointerId) return;
        if (!on && Math.abs(move.clientY - from) < DRAGS) return;
        if (!on) engine.current?.grab(move.clientY - top, false);
        on = true;
        engine.current?.drag(move.clientY - top);
      },
      { signal },
    );
    const end = (up: PointerEvent) => {
      if (up.pointerId !== down.pointerId) return;
      listening.abort();
      if (on) engine.current?.release();
    };
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) element.addEventListener(name, end, { signal });
  };

  const points = drawn?.geometry.points ?? [];
  const at = points.findIndex(({ row, moment }) => row === place && moment === index);
  const item = place < 0 ? null : incidents[place];
  return (
    <section className="timeline" aria-label="Timeline" inert={closed}>
      {drawer && <Grip drawer="timeline" />}
      <header className="timeline-top">
        <Day>{day ?? ""}</Day>
        <Segments label="Show" options={KINDS} value={kind} onChange={(value) => actions.filterBy(value) || showMessage(NOTHING[value])} />
        <IconButton icon="grid" label="Show as grid" hint="Grid (G)" kind="flat" onClick={() => openPath(GRID)} />
      </header>
      <div ref={view} className="timeline-view">
        <div
          ref={scroller}
          className="timeline-scroll"
          {...swipe}
          onScroll={() => engine.current?.scroll()}
          onWheel={wheel}
          onTouchStart={() => {
            actions.pause();
            engine.current?.touch(true);
          }}
          onTouchEnd={({ touches }) => touches.length === 0 && engine.current?.touch(false)}
          onTouchCancel={() => engine.current?.touch(false)}
        >
          <div style={{ height: size.height + (points[points.length - 1]?.s ?? 0) }}>
            <div className="timeline-layer" style={{ height: size.height || undefined }}>
              <div ref={list} className="timeline-list" style={{ height: drawn?.geometry.height }}>
                {drawn && <Marks items={drawn.items} geometry={drawn.geometry} />}
                <ul>
                  {items.map((one, row) => {
                    const token = one.picture;
                    return (
                      <li key={one.id}>
                        <Card item={one} picture={token && pictureKey(one.id, token)} top={drawn?.ids[row] === one.id ? drawn.geometry.boxes[row]?.y : undefined} now={one.id === chosen} onChoose={choose} />
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </div>
        </div>
        <div className="timeline-ruler" onPointerDown={hold(true)} onWheel={wheelAlong} />
        <div ref={playhead} className="timeline-playhead" onWheel={wheelAlong}>
          <div
            className="timeline-handle"
            role="slider"
            tabIndex={0}
            aria-label="Time"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={Math.max(last, points.length - 1)}
            aria-valuenow={Math.max(0, at)}
            aria-valuetext={item ? `${dayName(item.started)} ${clock(item.started)}, ${item.title}` : ""}
            onPointerDown={hold(false)}
          >
            <span ref={time} className="number" />
          </div>
        </div>
      </div>
    </section>
  );
}
