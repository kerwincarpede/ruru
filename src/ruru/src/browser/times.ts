const relative = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });

/** How long ago `then` was, both in seconds since 1970: "just now", "5 minutes ago", "yesterday". */
export function ago(then: number, now = Date.now() / 1000): string {
  const minutes = Math.floor((now - then) / 60);
  if (minutes < 1) return "just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  return relative.format(-Math.floor(hours / 24), "day");
}

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const exact = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dated = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** The time of day of `at`, in seconds since 1970: "02:14". */
export function clock(at: number): string {
  return time.format(at * 1000);
}

/** The same with its seconds: "02:14:05". */
export function exactClock(at: number): string {
  return exact.format(at * 1000);
}

/** The local date of `at` as a date field has it: "2026-01-21". */
export function dateValue(at: number): string {
  const then = new Date(at * 1000);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${then.getFullYear()}-${two(then.getMonth() + 1)}-${two(then.getDate())}`;
}

/** The day and time of `at`: "Today 02:14", "Yesterday 19:40", "21 January 08:00". */
export function moment(at: number, now = Date.now() / 1000): string {
  const then = new Date(at * 1000);
  const today = new Date(now * 1000);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const date = then.toDateString();
  let on = then.getFullYear() === today.getFullYear() ? dayOf(at) : dated.format(then);
  if (date === today.toDateString()) on = "Today";
  else if (date === yesterday.toDateString()) on = "Yesterday";
  return `${on} ${clock(at)}`;
}

/** From one moment to another: "Today 02:14 to 02:19". */
export function span(from: number, to: number, now = Date.now() / 1000): string {
  const sameDay = new Date(from * 1000).toDateString() === new Date(to * 1000).toDateString();
  if (sameDay && clock(from) === clock(to)) return moment(from, now);
  return `${moment(from, now)} to ${sameDay ? clock(to) : moment(to, now)}`;
}

/** The day of `at` as people say it: "Today", "Yesterday", "21 January". */
export function dayName(at: number, now = Date.now() / 1000): string {
  return moment(at, now).slice(0, -6);
}

/** The start of the local day `days` after the one `at` is in. */
export function midnight(at: number, days = 0): number {
  const then = new Date(at * 1000);
  return new Date(then.getFullYear(), then.getMonth(), then.getDate() + days).getTime() / 1000;
}

/** How long something took: "45 s", "3 min 20 s", "2 h 5 min". */
export function lasting(seconds: number): string {
  const all = Math.max(0, Math.round(seconds));
  const hours = Math.floor(all / 3600);
  const minutes = Math.floor((all % 3600) / 60);
  const rest = all % 60;
  if (hours) return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
  if (!minutes) return `${rest} s`;
  // Seconds stop mattering after a while.
  return rest && minutes < 10 ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** The same without seconds, once there are minutes: "3 min". */
export function roughly(seconds: number): string {
  return lasting(seconds >= 60 ? Math.floor(seconds / 60) * 60 : seconds);
}

/** The day `time` falls on, in seconds since 1970: "21 January". */
export function dayOf(time: number): string {
  return day.format(time * 1000);
}
