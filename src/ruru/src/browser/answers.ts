import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { respondToIncident, type IncidentItem, type Verdict } from "../app/api";
import { signOut, SignedOut } from "../app/bridge";
import { clearUndo } from "../ui/message";
import { modalDepth } from "../ui/useModal";
import { announce } from "./announce";
import { VERDICTS, waits } from "./incidentData";

export const UNDO_MS = 10_000;
export const APART_MS = 450;
export const TURN_MS = 1000;
const KEPT = "ruru.answers";

export interface Given {
  verdict: Verdict;
  title: string;
  state: "held" | "sending" | "saved" | "failed";
  group: number;
  until: number;
  told: boolean;
  settled: boolean;
}

type All = ReadonlyMap<string, Given>;
type Kept = Record<string, Pick<Given, "verdict" | "title" | "until"> & { failed?: boolean }>;

const elsewhere = ({ state, told }: Given) => state === "held" && !told;

function readKept(): Kept {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEPT) ?? "{}");
    return typeof kept === "object" && kept !== null ? (kept as Kept) : {};
  } catch {
    return {};
  }
}

function writeKept(before: All, after: All): void {
  const kept = readKept();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const mine = after.get(id);
    if (mine && elsewhere(mine)) continue;
    if (kept[id]?.until === before.get(id)?.until) delete kept[id];
    if (!mine || mine.state === "saved" || kept[id]?.until > mine.until) continue;
    const { verdict, title, until, state } = mine;
    kept[id] = { verdict, title, until, failed: state === "failed" };
  }
  store(kept);
}

function store(kept: Kept): void {
  try {
    if (Object.keys(kept).length > 0) window.localStorage.setItem(KEPT, JSON.stringify(kept));
    else window.localStorage.removeItem(KEPT);
  } catch {}
}

export function createAnswers() {
  let given: All = new Map();
  let known: IncidentItem[] | null = null;
  let groups = 0;
  let last = -Infinity;
  const sent = new Map<string, Verdict>();
  const sending = new Map<string, Promise<void>>();
  const timers = new Map<number, number>();
  const listeners = new Set<() => void>();

  const change = (next: Map<string, Given>) => {
    writeKept(given, next);
    given = next;
    for (const listener of listeners) listener();
  };
  const put = (ids: string[], more: Partial<Given>) => {
    const next = new Map(given);
    for (const id of ids) {
      const now = next.get(id);
      if (now) next.set(id, { ...now, ...more });
    }
    change(next);
  };
  const drop = (ids: string[]) => {
    const next = new Map(given);
    for (const id of ids) next.delete(id);
    change(next);
  };
  const idsOf = (wanted: (one: Given) => boolean) => [...given].filter(([, one]) => wanted(one)).map(([id]) => id);

  const isSaved = (id: string, verdict: Verdict) => known?.find((item) => item.id === id)?.response === verdict && (sent.get(id) ?? verdict) === verdict;
  const sendOne = async (id: string, { verdict, title, group }: Given, lost: string[]): Promise<void> => {
    await sending.get(id);
    const ended = (state: "saved" | "failed") => {
      const now = given.get(id);
      const same = now?.group === group && now.state === "sending";
      if (same) put([id], { state });
      return same;
    };
    try {
      if (!isSaved(id, verdict)) {
        sent.set(id, verdict);
        await respondToIncident(id, verdict);
      }
      ended("saved");
    } catch (problem) {
      if (ended("failed") && !(problem instanceof SignedOut)) lost.push(title);
    }
  };
  const send = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    put(ids, { state: "sending" });
    const lost: string[] = [];
    await Promise.all(
      ids.map((id) => {
        const one = sendOne(id, given.get(id) as Given, lost);
        sending.set(id, one);
        return one.finally(() => sending.get(id) === one && sending.delete(id));
      }),
    );
    if (lost.length > 0) announce(lost.length === 1 ? `Your answer was not saved: ${lost[0]}` : `${lost.length} answers were not saved.`);
  };
  const due = (group: number) => {
    window.clearTimeout(timers.get(group));
    timers.delete(group);
    follow();
    return send(idsOf((one) => one.group === group && one.state === "held"));
  };
  const wait = (group: number, time: number) => {
    window.clearTimeout(timers.get(group));
    timers.set(group, window.setTimeout(() => void due(group), time));
  };
  const follow = (wanted = elsewhere) => {
    const kept = readKept();
    const gone = idsOf(wanted).filter((id) => kept[id]?.until !== given.get(id)?.until);
    if (gone.length > 0) drop(gone);
  };
  const flush = (all: boolean) => {
    const ids = idsOf((one) => one.state === "held" && (all || one.told));
    for (const group of new Set(ids.map((id) => given.get(id)?.group ?? 0))) {
      window.clearTimeout(timers.get(group));
      timers.delete(group);
    }
    return send(ids);
  };
  const undo = (ids: string[]) => {
    const held = ids.filter((id) => given.get(id)?.state === "held");
    if (held.length === 0) return;
    drop(held);
    clearUndo();
    announce(held.length === 1 ? "Undone. No answer yet." : `Undone. ${held.length} incidents have no answer yet.`);
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    given: () => given,
    give: (items: IncidentItem[], verdict: Verdict): boolean => {
      const now = Date.now();
      if (now - last < APART_MS || items.length === 0) return false;
      last = now;
      groups += 1;
      const next = new Map(given);
      for (const { id, title } of items) next.set(id, { verdict, title, state: "held", group: groups, until: now + UNDO_MS, told: true, settled: false });
      change(next);
      wait(groups, UNDO_MS);
      announce(`${VERDICTS[verdict]}: ${items.length === 1 ? items[0].title : `${items.length} incidents`}. You can undo this for 10 seconds.`);
      return true;
    },
    undo,
    undoLast: (): boolean => {
      const held = [...given.values()].filter((one) => one.state === "held");
      if (held.length === 0) return false;
      const newest = Math.max(...held.map((one) => one.group));
      undo(idsOf((one) => one.group === newest));
      return true;
    },
    newest: (): { ids: string[]; verdict: Verdict; until: number } | null => {
      const [newest] = [...given.values()].filter((one) => one.state === "held" && one.told).sort((a, b) => b.group - a.group);
      return newest ? { ids: idsOf((one) => one.group === newest.group && one.state === "held"), verdict: newest.verdict, until: newest.until } : null;
    },
    again: () => send(idsOf((one) => one.state === "failed")),
    giveUp: () => drop(idsOf((one) => one.state === "failed")),
    flush: () => flush(false),
    follow: () => follow(({ state }) => state === "held"),
    leave: () => flush(true),
    clear: () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      change(new Map());
      store({});
    },
    forget: () => {
      const answered = new Set(known?.filter((item) => item.response !== null).map((item) => item.id));
      const old = [...given].filter(([id, { state }]) => state === "saved" && answered.has(id)).map(([id]) => id);
      if (old.length > 0) drop(old);
    },
    saw: (items: IncidentItem[]) => {
      const first = known === null;
      known = items;
      if (!first) {
        const settled = items.filter(({ id, response }) => given.get(id)?.state === "saved" && !given.get(id)?.settled && response === given.get(id)?.verdict);
        if (settled.length > 0) put(settled.map(({ id }) => id), { settled: true });
        return;
      }
      const now = Date.now();
      const next = new Map(given);
      const kept = readKept();
      for (const [id, { verdict, title, until, failed }] of Object.entries(kept)) {
        const item = items.find((one) => one.id === id);
        if (next.has(id) || until > now + UNDO_MS) continue;
        if (!item || item.response === verdict) {
          if (until <= now) delete kept[id];
          continue;
        }
        const over = until <= now && !waits(item);
        groups += 1;
        next.set(id, { verdict, title, until, state: failed || over ? "failed" : "held", group: groups, told: false, settled: false });
        if (!failed && !over) wait(groups, until > now ? until - now + TURN_MS : 0);
      }
      store(kept);
      change(next);
    },
  };
}

export type Answers = ReturnType<typeof createAnswers>;

let mounted: Answers | null = null;

export async function leave(): Promise<void> {
  await mounted?.leave();
  await signOut();
  mounted?.clear();
}

export function answered<T extends IncidentItem>(items: T[], given: All): T[] {
  return items.map((item) => {
    const mine = given.get(item.id);
    return mine && mine.state !== "failed" && !mine.settled ? { ...item, response: mine.verdict } : item;
  });
}

export const AnswersContext = createContext<Answers | null>(null);

export function useAnswers(): { answers: Answers; given: All } {
  const [spare] = useState(createAnswers);
  const answers = useContext(AnswersContext) ?? spare;
  return { answers, given: useSyncExternalStore(answers.subscribe, answers.given) };
}

export function useAnswering(items: IncidentItem[] | null, listed: boolean, path: string, overModal = false): { answers: Answers; shown: IncidentItem[] | null } {
  const [answers] = useState(createAnswers);
  const given = useSyncExternalStore(answers.subscribe, answers.given);
  const allowOver = useRef(overModal);
  useEffect(() => {
    allowOver.current = overModal;
  }, [overModal]);
  useEffect(() => {
    mounted = answers;
    return () => {
      mounted = null;
    };
  }, [answers]);
  useEffect(() => {
    if (items && listed) answers.saw(items);
  }, [answers, items, listed]);
  useEffect(() => {
    const leave = () => {
      if (!document.hidden) return;
      clearUndo();
      void answers.flush();
    };
    const follow = ({ key }: StorageEvent) => {
      if (key === KEPT || key === null) answers.follow();
    };
    const undo = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "z" || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest("input, select, textarea, [contenteditable], [inert]")) return;
      if (modalDepth() !== (allowOver.current ? 1 : 0) || document.querySelector('[role="menu"]')) return;
      if (answers.undoLast()) event.preventDefault();
    };
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("keydown", undo);
    window.addEventListener("storage", follow);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("keydown", undo);
      window.removeEventListener("storage", follow);
    };
  }, [answers]);
  useEffect(
    () => () => {
      void answers.flush();
      answers.forget();
    },
    [answers, path],
  );
  return { answers, shown: useMemo(() => items && answered(items, given), [items, given]) };
}
