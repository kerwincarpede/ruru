export function isMac(platform = navigator.userAgent): boolean {
  return /Mac|iPhone|iPad/.test(platform);
}

export type Shortcut = "settings" | "fullScreen";

export function shortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">, mac = isMac()): Shortcut | null {
  if (event.key === "," && (mac ? event.metaKey : event.ctrlKey) && !event.altKey) return "settings";
  if (mac ? event.ctrlKey && event.metaKey && event.key.toLowerCase() === "f" : event.key === "F11") return "fullScreen";
  return null;
}
