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

/** The day `time` falls on, in seconds since 1970: "21 January". */
export function dayOf(time: number): string {
  return day.format(time * 1000);
}
