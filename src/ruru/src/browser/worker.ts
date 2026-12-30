/** Registers the service worker that lets browsers such as Edge on Android install Ruru as an app. */
export function registerWorker(browser: Navigator = navigator): void {
  if (!("serviceWorker" in browser)) return;
  browser.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
}
