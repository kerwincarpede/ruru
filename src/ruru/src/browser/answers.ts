import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { respondToIncident, type IncidentItem, type Verdict } from "../app/api";
import { signOut, SignedOut } from "../app/bridge";
import { announce } from "./announce";
import { VERDICTS, waits } from "./incidentData";

export const UNDO_MS = 10_000;
export const APART_MS = 450;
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

function readKept(): Kept {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEPT) ?? "{}");
    return typeof kept === "object" && kept !== null ? (kept as Kept) : {};
  } catch {
    return {};
  }
}

function writeKept(given: All): void {
  const kept: Kept = {};
  for (const [id, { state, verdict, title, until }] of given) if (state !== "saved") kept[id] = { verdict, title, until, failed: state === "failed" };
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
  const timers = new Map<number, number>();
  const listeners = new Set<() => void>();

  const change = (next: Map<string, Given>) => {
    given = next;
    writeKept(next);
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

  const send = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    put(ids, { state: "sending" });
    const lost: string[] = [];
    await Promise.all(
      ids.map(async (id) => {
        const { verdict, title } = given.get(id) as Given;
        try {
          if (known?.find((item) => item.id === id)?.response !== verdict) await respondToIncident(id, verdict);
          put([id], { state: "saved" });
        } catch (problem) {
          put([id], { state: "failed" });
          if (!(problem instanceof SignedOut)) lost.push(title);
        }
      }),
    );
    if (lost.length > 0) announce(lost.length === 1 ? `Your answer was not saved: ${lost[0]}` : `${lost.length} answers were not saved.`);
  };
  const due = (group: number) => {
    window.clearTimeout(timers.get(group));
    timers.delete(group);
    return send(idsOf((one) => one.group === group && one.state === "held"));
  };
  const wait = (group: number, time: number) => {
    window.clearTimeout(timers.get(group));
    timers.set(group, window.setTimeout(() => void due(group), time));
  };
  const undo = (ids: string[]) => {
    const held = ids.filter((id) => given.get(id)?.state === "held");
    if (held.length === 0) return;
    drop(held);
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
    flush: () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      return send(idsOf((one) => one.state === "held"));
    },
    clear: () => change(new Map()),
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
      const open = new Set(items.filter(waits).map((item) => item.id));
      const next = new Map(given);
      for (const [id, { verdict, title, until, failed }] of Object.entries(readKept())) {
        if (!open.has(id) || next.has(id)) continue;
        groups += 1;
        next.set(id, { verdict, title, until, state: failed ? "failed" : "held", group: groups, told: false, settled: false });
        if (!failed) wait(groups, Math.min(UNDO_MS, Math.max(0, until - Date.now())));
      }
      change(next);
    },
  };
}

export type Answers = ReturnType<typeof createAnswers>;

let mounted: Answers | null = null;

export async function leave(): Promise<void> {
  await mounted?.flush();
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

export function useAnswering(items: IncidentItem[] | null, listed: boolean, path: string): { answers: Answers; shown: IncidentItem[] | null } {
  const [answers] = useState(createAnswers);
  const given = useSyncExternalStore(answers.subscribe, answers.given);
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
    const leave = () => void (document.hidden && answers.flush());
    const undo = (event: KeyboardEvent) => {
      const typing = event.target instanceof Element && event.target.closest("input, select, textarea, [role=dialog]");
      if (typing || event.key !== "z" || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
      if (answers.undoLast()) event.preventDefault();
    };
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("keydown", undo);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("keydown", undo);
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
