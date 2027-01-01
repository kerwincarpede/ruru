import type { HomeEntity, HomeInput, HomeSettings } from "../app/api";

export interface HomeDraft {
  url: string;
  token: string;
  entities: string[];
  alarm: string;
  everyCamera: boolean;
  chosen: string[];
}

const SHOWN = 40;

export const isAlarm = (id: string) => id.startsWith("alarm_control_panel.");

export function savedHomeDraft({ url, entities, alarm, cameras }: HomeSettings): HomeDraft {
  return { url, token: "", entities, alarm, everyCamera: cameras.length === 0, chosen: cameras };
}

export function homeInput({ url, token, entities, alarm, everyCamera, chosen }: HomeDraft): HomeInput {
  return { url: url.trim(), token: token.trim() || null, entities, alarm, cameras: everyCamera ? [] : chosen };
}

const bare = (url: string) => url.trim().replace(/\/+$/, "");

export function tokenKept(home: HomeDraft, saved: HomeSettings): boolean {
  return saved.tokenSaved && bare(home.url) === saved.url;
}

export function homeNow({ url, entities, alarm }: HomeDraft, noAi: boolean): string {
  if (!url.trim()) return "Not connected. Nothing is checked for the alarm";
  const followed = entities.length === 0 ? "No sensors" : entities.length === 1 ? "1 sensor" : `${entities.length} sensors`;
  if (alarm && noAi) return `${followed}. Nothing is checked for the alarm without an AI`;
  return alarm ? `${followed}. Checks the cameras while the alarm is on` : `${followed}. No alarm chosen`;
}

export const lacks = (listed: HomeEntity[], id: string) => id !== "" && !listed.some((entity) => entity.id === id);

export function found(listed: HomeEntity[], { alarm, entities }: HomeDraft): string {
  const count = `Connected. Found ${listed.length} ${listed.length === 1 ? "entity" : "entities"}`;
  const sensors = entities.filter((id) => lacks(listed, id)).length;
  const missing = [lacks(listed, alarm) && "your alarm", sensors > 0 && (sensors === 1 ? "1 chosen sensor" : `${sensors} chosen sensors`)].filter(Boolean);
  return missing.length === 0 ? `${count}.` : `${count}, but not ${missing.join(" or ")}.`;
}

export function offered(listed: HomeEntity[], chosen: string[], find: string): { shown: HomeEntity[]; more: number } {
  const known = new Set(listed.map(({ id }) => id));
  const all = [...chosen.filter((id) => !known.has(id)).map((id) => ({ id, name: id })), ...listed].filter(({ id }) => !isAlarm(id));
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = all.filter(({ id, name }) => {
    const text = `${name} ${id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const picked = matches.filter(({ id }) => chosen.includes(id));
  const rest = matches.filter(({ id }) => !chosen.includes(id));
  const room = Math.max(0, SHOWN - picked.length);
  return { shown: [...picked, ...rest.slice(0, room)], more: Math.max(0, rest.length - room) };
}
